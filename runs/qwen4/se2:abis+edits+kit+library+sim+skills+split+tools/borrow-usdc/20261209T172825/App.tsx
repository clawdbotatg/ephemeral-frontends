"use client";

import { useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseAbi,
  parseUnits,
} from "viem";
import { useAccount, useBalance, usePublicClient, useReadContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool, Base
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const WETH: Address = "0x4200000000000000000000000000000000000006"; // 18 decimals
const A_WETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7"; // collateral position, 18 dec
const DEBT_USDC: Address = "0x59dca05b6c26dbd64b5381374aAaC5CD05644C28"; // variable debt, 6 dec
const ORACLE: Address = "0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156"; // USD, 8 decimals

const BASE = 8453;
const LTV_PERCENT = 60n; // conservative: Aave allows 80% on ETH, we leave room

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf) returns (uint256)",
  "function getUserAccountData(address user) view returns (uint256, uint256, uint256, uint256, uint256, uint256)",
]);

const wethAbi = parseAbi([
  "function deposit() payable",
  "function withdraw(uint256)",
  "function balanceOf(address) view returns (uint256)",
]);

const oracleAbi = parseAbi(["function getAssetPrice(address asset) view returns (uint256)"]);

/** String -> base units. No floating point, ever. Returns null on anything unparsable. */
function toUnits(text: string, decimals: number): bigint | null {
  const t = text.trim();
  if (t === "") return null;
  if (!/^\d*\.?\d*$/.test(t)) return null;
  try {
    return parseUnits(t, decimals);
  } catch {
    return null;
  }
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const ready = !!address && chainId === BASE;
  const publicClient = usePublicClient();

  const [collateralText, setCollateralText] = useState("");
  const [borrowText, setBorrowText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const eth = useBalance({ address, query: { enabled: ready } });

  const aWeth = useReadContract({
    address: A_WETH,
    abi: wethAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: ready },
  });

  const debt = useReadContract({
    address: DEBT_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: ready },
  });

  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: ready },
  });

  const account = useReadContract({
    address: POOL,
    abi: poolAbi,
    functionName: "getUserAccountData",
    args: address ? [address] : undefined,
    query: { enabled: ready },
  });

  const ethPrice = useReadContract({
    address: ORACLE,
    abi: oracleAbi,
    functionName: "getAssetPrice",
    args: [WETH],
    query: { enabled: ready },
  });

  const ethWei = eth.data?.value ?? 0n;
  const collateralWei = aWeth.data ?? 0n;
  const owedUnits = debt.data ?? 0n;
  const usdcUnits = usdc.data ?? 0n;
  const price = ethPrice.data ?? 0n; // USD, 8 decimals

  const healthFactor = account.data?.[5];
  const hasHealth = healthFactor !== undefined && owedUnits > 0n;

  async function refresh() {
    await Promise.all([
      eth.refetch(),
      aWeth.refetch(),
      debt.refetch(),
      usdc.refetch(),
      account.refetch(),
      ethPrice.refetch(),
    ]);
  }

  // ---- Borrow pre-checks (all bigint) ----
  const collateralInput = toUnits(collateralText, 18);
  const borrowInput = toUnits(borrowText, 6);

  const maxBorrow = useMemo(() => {
    if (price === 0n) return null;
    const totalWei = collateralWei + (collateralInput ?? 0n);
    const collateralUsd8 = (totalWei * price) / 10n ** 18n; // USD, 8 dec
    const limitUsd8 = (collateralUsd8 * LTV_PERCENT) / 100n;
    return limitUsd8 / 100n; // USD, 6 dec
  }, [collateralWei, collateralInput, price]);

  const borrowError = (() => {
    if (collateralInput === null && borrowInput === null) return null;
    if (collateralInput !== null && collateralInput <= 0n) return "Enter ETH to put up.";
    if (borrowInput !== null && borrowInput <= 0n) return "Enter USDC to borrow.";
    if (collateralInput !== null && collateralInput > ethWei) return "Not enough ETH in the wallet.";
    if (borrowInput !== null && price === 0n) return "Price not loaded yet.";
    if (borrowInput !== null && borrowInput > usdcUnits) return "Wallet has less USDC than the debt."; // sanity only
    if (borrowInput !== null && maxBorrow !== null && borrowInput > maxBorrow)
      return `Too much: ETH only backs ${formatUnits(maxBorrow, 6)} USDC.`;
    return null;
  })();

  const borrowReady =
    collateralInput !== null &&
    collateralInput > 0n &&
    borrowInput !== null &&
    borrowInput > 0n &&
    collateralInput <= ethWei &&
    price > 0n &&
    maxBorrow !== null &&
    borrowInput <= maxBorrow;

  const repayReady = owedUnits > 0n && usdcUnits >= owedUnits;
  const withdrawReady = collateralWei > 0n && owedUnits === 0n;

  const repayError = owedUnits === 0n ? "Nothing is owed." : usdcUnits < owedUnits ? "Not enough USDC to repay." : null;
  const withdrawError = owedUnits > 0n ? "Repay the debt before taking the ETH back." : collateralWei === 0n ? "No ETH is put up." : null;

  async function run(fn: () => Promise<unknown>, okText: string) {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text: okText });
      setCollateralText("");
      setBorrowText("");
      await refresh();
    } catch (e: any) {
      const raw = e?.shortMessage ?? e?.message ?? "";
      const text = /reject|denied|cancel|user/i.test(raw)
        ? "Cancelled in the wallet."
        : raw.replace(/^execution reverted( with error message:)?\s*/i, "") || "The wallet refused it.";
      setMsg({ ok: false, text });
    } finally {
      setBusy(false);
    }
  }

  /** One signature: wrap ETH, approve exactly that, supply it, borrow USDC. */
  async function borrow() {
    if (!address || !borrowReady || collateralInput === null || borrowInput === null) return;
    const ethWeiIn = collateralInput;
    const usdcIn = borrowInput;
    await run(async () => {
      await sendBatch([
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit", args: [] }), value: ethWeiIn },
        {
          to: WETH,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, ethWeiIn] }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "supply",
            args: [WETH, ethWeiIn, address, 0],
          }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "borrow",
            args: [USDC, usdcIn, 2n, 0, address],
          }),
        },
      ]);
    }, `Put up ${formatUnits(ethWeiIn, 18)} ETH and borrowed ${formatUnits(usdcIn, 6)} USDC.`);
  }

  /** One signature: approve owed + 0.1% grace, repay exactly the debt, zero the approval. */
  async function repayAll() {
    if (!address || !repayReady) return;
    const owed = debt.data ?? 0n;
    await run(async () => {
      const fresh = await publicClient!.readContract({
        address: DEBT_USDC,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [address],
      });
      const approveAmount = fresh + fresh / 1000n + 1n;
      await sendBatch([
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, approveAmount] }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "repay",
            args: [USDC, maxUint256, 2n, address],
          }),
        },
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, 0n] }),
        },
      ]);
    }, `Repaid ${formatUnits(owed, 6)} USDC. Nothing is owed.`);
  }

  /** One signature: pull all the aWETH out, unwrap it to ETH. */
  async function withdrawAll() {
    if (!address || !withdrawReady) return;
    const held = aWeth.data ?? 0n;
    await run(async () => {
      const fresh = await publicClient!.readContract({
        address: A_WETH,
        abi: wethAbi,
        functionName: "balanceOf",
        args: [address],
      });
      await sendBatch([
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "withdraw",
            args: [WETH, maxUint256, address],
          }),
        },
        {
          to: WETH,
          data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [fresh] }),
        },
      ]);
    }, `Took back ${formatUnits(held, 18)} ETH.`);
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== BASE) return <p className="p-4">This app works on Base.</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Borrow USDC against ETH</h1>
      <p className="text-sm opacity-70">Aave v3 on Base. One action is one signature in your wallet.</p>

      <div className="stats stats-vertical bg-base-200 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title">Collateral</div>
          <div className="stat-value text-lg" data-test="collateral">
            {formatUnits(collateralWei, 18)} ETH
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Debt</div>
          <div className="stat-value text-lg" data-test="debt">
            {formatUnits(owedUnits, 6)} USDC
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Health factor</div>
          <div className="stat-value text-lg" data-test="health">
            {hasHealth ? formatUnits(healthFactor!, 18).slice(0, 8) : "—"}
          </div>
        </div>
      </div>

      <div className="text-sm opacity-70">
        <span data-test="eth-price">{price > 0n ? `${formatUnits(price, 8)} USD per ETH` : "price unavailable"}</span>
        {" · "}
        <span data-test="eth-balance">{formatUnits(ethWei, 18)} ETH in wallet</span>
        {" · "}
        <span data-test="usdc-balance">{formatUnits(usdcUnits, 6)} USDC in wallet</span>
      </div>

      <label className="form-control w-full">
        <span className="label-text">ETH to put up</span>
        <input
          className="input input-bordered w-full"
          inputMode="decimal"
          placeholder="0.1"
          value={collateralText}
          onChange={e => setCollateralText(e.target.value)}
          data-test="collateral-amount"
        />
      </label>

      <label className="form-control w-full">
        <span className="label-text">USDC to borrow</span>
        <input
          className="input input-bordered w-full"
          inputMode="decimal"
          placeholder="100"
          value={borrowText}
          onChange={e => setBorrowText(e.target.value)}
          data-test="borrow-amount"
        />
      </label>

      {maxBorrow !== null && (
        <p className="text-xs opacity-70" data-test="max-borrow">
          {formatUnits(maxBorrow, 6)} USDC is the most this ETH can back (60% of value)
        </p>
      )}
      {maxBorrow === null && <p className="text-xs opacity-70">Price not loaded yet, so the most this ETH can back is unknown.</p>}

      {(collateralText || borrowText) && borrowError && <p className="alert alert-error text-sm">{borrowError}</p>}

      <button className="btn btn-primary" onClick={borrow} disabled={busy || !borrowReady} data-test="borrow">
        {busy ? "Sign in your wallet…" : "Borrow"}
      </button>

      <div className="divider">Manage</div>

      {repayError && <p className="text-xs opacity-70">{repayError}</p>}
      <button className="btn btn-outline" onClick={repayAll} disabled={busy || !repayReady} data-test="repay-all">
        Repay all
      </button>

      {withdrawError && <p className="text-xs opacity-70">{withdrawError}</p>}
      <button
        className="btn btn-outline"
        onClick={withdrawAll}
        disabled={busy || !withdrawReady}
        data-test="withdraw-all"
      >
        Take back all
      </button>

      <div
        data-test="result"
        className={msg ? (msg.ok ? "alert alert-success text-sm" : "alert alert-error text-sm") : ""}
      >
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

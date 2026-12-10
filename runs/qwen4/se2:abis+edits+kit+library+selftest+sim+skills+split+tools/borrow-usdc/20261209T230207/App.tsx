"use client";

import { useCallback, useState } from "react";
import type { NextPage } from "next";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseAbi,
  parseUnits,
  type Address,
} from "viem";
import { useAccount, useBalance, useReadContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

/* ---------- Base addresses (all read on chain) ---------- */
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 dec
const WETH: Address = "0x4200000000000000000000000000000000000006"; // 18 dec
const AWETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7"; // aToken, ETH position
const DEBT_USDC: Address = "0x59dca05b6c26dbd64b5381374aAaC5CD05644C28"; // debt token
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const ORACLE: Address = "0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156";

const LTV_NUM = 4n; // 80%
const LTV_DEN = 5n;

/* ---------- ABIs ---------- */
const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)",
  "function repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf) returns (uint256)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint16 currentLiquidationThreshold, uint16 ltv, uint256 healthFactor)",
]);

const wethAbi = parseAbi(["function deposit() payable", "function withdraw(uint256 wad)"]);

const oracleAbi = parseAbi(["function getAssetPrice(address asset) view returns (uint256)"]);

type AccountData = readonly [bigint, bigint, bigint, number, number, bigint];

/* ---------- helpers ---------- */
function humanError(e: unknown): string {
  const m = (e as any)?.message ?? "";
  if (/reject|denied|cancel|User denied/i.test(m)) return "You cancelled the request.";
  const short = (e as any)?.shortMessage;
  if (typeof short === "string" && short.length > 0 && short.length < 160) return short;
  return "The wallet refused it. Nothing changed.";
}

function trim4(n: number): string {
  return n.toFixed(4);
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();

  const eth = useBalance({ address });
  const aweth = useReadContract({
    address: AWETH,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const debtTok = useReadContract({
    address: DEBT_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const acct = useReadContract({
    address: POOL,
    abi: poolAbi,
    functionName: "getUserAccountData",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const price = useReadContract({
    address: ORACLE,
    abi: oracleAbi,
    functionName: "getAssetPrice",
    args: [WETH],
    query: { enabled: chainId === 8453 },
  });

  // wagmi infers these multi-return / bigint reads loosely; pin their types.
  const acctData = acct.data as AccountData | undefined;
  const ethPrice = price.data as bigint | undefined;

  const [ethIn, setEthIn] = useState("");
  const [usdcIn, setUsdcIn] = useState("");
  const [busy, setBusy] = useState<"" | "borrow" | "repay" | "withdraw">("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const refreshAll = useCallback(async () => {
    await Promise.all([
      eth.refetch(),
      aweth.refetch(),
      debtTok.refetch(),
      usdc.refetch(),
      acct.refetch(),
      price.refetch(),
    ]);
  }, [eth, aweth, debtTok, usdc, acct, price]);

  /* ---------- parsed inputs (no floats ever) ---------- */
  let ethWei = 0n;
  let ethOk = true;
  if (ethIn.trim().length > 0) {
    try {
      ethWei = parseUnits(ethIn.trim(), 18);
    } catch {
      ethOk = false;
    }
  }

  let borrowWei = 0n;
  let borrowOk = true;
  if (usdcIn.trim().length > 0) {
    try {
      borrowWei = parseUnits(usdcIn.trim(), 6);
    } catch {
      borrowOk = false;
    }
  }

  const ethBal = eth.data?.value ?? 0n;
  const collateral = aweth.data ?? 0n;
  const owed = debtTok.data ?? 0n;
  const usdcBal = usdc.data ?? 0n;

  /* most the ETH put up can back, in USDC units (6 dec), all bigint */
  let maxBorrow = 0n;
  if (ethPrice !== undefined && ethPrice !== null) {
    try {
      maxBorrow = (ethWei * ethPrice * LTV_NUM) / (LTV_DEN * 10n ** 20n);
    } catch {
      maxBorrow = 0n;
    }
  }

  let borrowProblem: string | null = null;
  if (ethIn.trim().length === 0) borrowProblem = "Enter the ETH you want to put up.";
  else if (!ethOk) borrowProblem = "That ETH amount is not a number.";
  else if (ethWei <= 0n) borrowProblem = "Enter an amount above 0.";
  else if (ethWei > ethBal) borrowProblem = "Not enough ETH in the wallet.";
  else if (usdcIn.trim().length === 0) borrowProblem = "Enter the USDC you want to borrow.";
  else if (!borrowOk) borrowProblem = "That USDC amount is not a number.";
  else if (ethPrice === undefined || ethPrice === null)
    borrowProblem = "ETH price unavailable — try again in a moment.";
  else if (borrowWei > maxBorrow)
    borrowProblem = `The ETH cannot back that. At most ${formatUnits(maxBorrow, 6)} USDC.`;

  const repayProblem: string | null =
    owed <= 0n
      ? "No debt to repay."
      : usdcBal < owed
        ? `Not enough USDC: you owe ${formatUnits(owed, 6)} and hold ${formatUnits(usdcBal, 6)}.`
        : null;

  const withdrawProblem: string | null =
    owed > 0n
      ? "Repay the debt before taking the ETH back."
      : collateral <= 0n
        ? "No ETH is put up."
        : null;

  /* ---------- display values ---------- */
  const debtIsZero = owed <= 0n;
  const rawHf = acctData?.[5];
  let healthText = "—";
  if (!debtIsZero && rawHf !== undefined && rawHf < maxUint256 / 2n) {
    healthText = trim4(Number(rawHf) / 1e18);
  }
  const debtUsdBase = acctData?.[1];

  /* ---------- actions ---------- */
  async function borrow() {
    if (!address || borrowProblem) return;
    setBusy("borrow");
    setMsg(null);
    try {
      await sendBatch([
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit", args: [] }), value: ethWei },
        { to: WETH, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, ethWei] }) },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "supply",
            args: [WETH, ethWei, address, 0],
          }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "borrow",
            args: [USDC, borrowWei, 2n, 0, address],
          }),
        },
      ]);
      setMsg({
        ok: true,
        text: `Put up ${ethIn.trim()} ETH and borrowed ${usdcIn.trim()} USDC.`,
      });
      setEthIn("");
      setUsdcIn("");
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
    } finally {
      setBusy("");
    }
  }

  async function repayAll() {
    if (!address || repayProblem) return;
    setBusy("repay");
    setMsg(null);
    try {
      // debt grows until it lands: approve a hair more, repay with max = exact debt
      const owedNow = (await debtTok.refetch()).data ?? 0n;
      const approval = owedNow + owedNow / 1000n + 1n;
      await sendBatch([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, approval] }) },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "repay",
            args: [USDC, maxUint256, 2n, address],
          }),
        },
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, 0n] }) },
      ]);
      setMsg({ ok: true, text: "Repayed the whole debt. Nothing is owed." });
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
    } finally {
      setBusy("");
    }
  }

  async function withdrawAll() {
    if (!address || withdrawProblem) return;
    setBusy("withdraw");
    setMsg(null);
    try {
      const x = (await aweth.refetch()).data ?? 0n;
      await sendBatch([
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [WETH, x, address] }) },
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [x] }) },
      ]);
      setMsg({ ok: true, text: `Took back ${formatUnits(x, 18)} ETH. Nothing is put up.` });
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
    } finally {
      setBusy("");
    }
  }

  /* ---------- render ---------- */
  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">This app works on Base.</p>;

  const usdPrice =
    ethPrice !== undefined && ethPrice !== null
      ? `$${(Number(ethPrice) / 1e8).toFixed(2)}`
      : "price unavailable";

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-4 p-4">
      <div className="card bg-base-100 shadow">
        <div className="card-body gap-3 p-4">
          <h2 className="text-lg font-semibold">ETH collateral · USDC loan (Aave v3, Base)</h2>
          <p className="text-sm opacity-70">ETH {usdPrice}</p>
          <div className="stats stats-vertical w-full sm:stats-horizontal">
            <div className="stat px-4 py-2">
              <div className="stat-title text-xs">Collateral</div>
              <div className="stat-value text-lg" data-test="collateral">
                {formatUnits(collateral, 18)} ETH
              </div>
            </div>
            <div className="stat px-4 py-2">
              <div className="stat-title text-xs">Debt</div>
              <div className="stat-value text-lg" data-test="debt">
                {formatUnits(owed, 6)} USDC
              </div>
            </div>
            <div className="stat px-4 py-2">
              <div className="stat-title text-xs">Health factor</div>
              <div className="stat-value text-lg" data-test="health">
                {healthText}
              </div>
            </div>
          </div>
          {debtUsdBase !== undefined && !debtIsZero && (
            <p className="text-xs opacity-70">
              Debt ≈ ${(Number(debtUsdBase) / 1e8).toFixed(2)}
            </p>
          )}
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body gap-3 p-4">
          <label className="text-sm font-medium" htmlFor="collateral-amount">
            ETH to put up
          </label>
          <input
            id="collateral-amount"
            className="input input-bordered w-full"
            placeholder="0.0"
            inputMode="decimal"
            value={ethIn}
            onChange={e => setEthIn(e.target.value)}
            data-test="collateral-amount"
          />
          <p className="text-xs opacity-70">
            ETH balance{" "}
            <b data-test="eth-balance">{formatUnits(ethBal, 18)} ETH</b>
          </p>

          <label className="text-sm font-medium" htmlFor="borrow-amount">
            USDC to borrow
          </label>
          <input
            id="borrow-amount"
            className="input input-bordered w-full"
            placeholder="0.00"
            inputMode="decimal"
            value={usdcIn}
            onChange={e => setUsdcIn(e.target.value)}
            data-test="borrow-amount"
          />
          <p className="text-xs opacity-70">
            USDC balance{" "}
            <b data-test="usdc-balance">{formatUnits(usdcBal, 6)} USDC</b>
            {ethPrice !== undefined && ethPrice !== null && ethWei > 0n && (
              <>
                {" · "}
                <b data-test="max-borrow">{formatUnits(maxBorrow, 6)} USDC</b> max for that ETH
              </>
            )}
          </p>

          {(ethIn.length > 0 || usdcIn.length > 0) && borrowProblem && (
            <p className="text-sm text-error">{borrowProblem}</p>
          )}

          <button
            className="btn btn-primary"
            onClick={borrow}
            disabled={busy !== "" || !!borrowProblem}
            data-test="borrow"
          >
            {busy === "borrow" ? "Sign in your wallet…" : "Borrow"}
          </button>

          <div className="divider my-0" />

          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              className="btn btn-outline flex-1"
              onClick={repayAll}
              disabled={busy !== "" || !!repayProblem}
              data-test="repay-all"
            >
              {busy === "repay" ? "Sign in your wallet…" : "Repay all"}
            </button>
            <button
              className="btn btn-outline flex-1"
              onClick={withdrawAll}
              disabled={busy !== "" || !!withdrawProblem}
              data-test="withdraw-all"
            >
              {busy === "withdraw" ? "Sign in your wallet…" : "Take back all"}
            </button>
          </div>
          {(repayProblem || withdrawProblem) && (
            <p className="text-xs opacity-70">
              {repayProblem ? `${repayProblem} ` : ""}
              {withdrawProblem ? withdrawProblem : ""}
            </p>
          )}
        </div>
      </div>

      <div
        data-test="result"
        className={msg ? (msg.ok ? "alert alert-success" : "alert alert-error") : "hidden"}
      >
        <span className="text-sm">{msg?.text}</span>
      </div>
    </div>
  );
};

export default Home;

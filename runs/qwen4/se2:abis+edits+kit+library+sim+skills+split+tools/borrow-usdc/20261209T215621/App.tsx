"use client";

import { useState } from "react";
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
import { useAccount, useBalance, useReadContracts } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

// Aave v3 on Base (all verified by reads)
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const WETH: Address = "0x4200000000000000000000000000000000000006"; // 18 decimals
const AWETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7"; // aWETH: ETH put up
const DEBT: Address = "0x59dca05b6c26dbd64b5381374aAaC5CD05644C28"; // variableDebtBasUSDC
const ORACLE: Address = "0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156";

const ETH_LTV_BPS = 8000n; // 80% on Aave Base
const GAS_BUFFER = 2n * 10n ** 15n; // keep 0.002 ETH for gas

const wethAbi = parseAbi([
  "function deposit() payable",
  "function withdraw(uint256 amount)",
]);

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)",
  "function repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf) returns (uint256)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)",
]);

const oracleAbi = parseAbi(["function getAssetPrice(address asset) view returns (uint256)"]);

function toUnits(s: string, decimals: number): bigint | null {
  try {
    const t = s.trim();
    if (!t) return null;
    return parseUnits(t, decimals); // string math, never floats
  } catch {
    return null;
  }
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const onBase = chainId === 8453;

  const eth = useBalance({ address, query: { enabled: !!address && onBase } });

  const reads = useReadContracts({
    contracts: [
      { address: AWETH, abi: erc20Abi, functionName: "balanceOf", args: address ? [address] : undefined },
      { address: DEBT, abi: erc20Abi, functionName: "balanceOf", args: address ? [address] : undefined },
      { address: USDC, abi: erc20Abi, functionName: "balanceOf", args: address ? [address] : undefined },
      { address: POOL, abi: poolAbi, functionName: "getUserAccountData", args: address ? [address] : undefined },
      { address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [WETH] },
    ],
    query: { enabled: !!address && onBase },
  });

  const collateral = reads.data?.[0]?.status === "success" ? (reads.data[0].result as bigint) : undefined;
  const debt = reads.data?.[1]?.status === "success" ? (reads.data[1].result as bigint) : undefined;
  const usdcBalance = reads.data?.[2]?.status === "success" ? (reads.data[2].result as bigint) : undefined;
  const account = reads.data?.[3]?.status === "success" ? (reads.data[3].result as readonly bigint[]) : undefined;
  const ethPrice = reads.data?.[4]?.status === "success" ? (reads.data[4].result as bigint) : undefined; // USD, 8 dec

  const [collateralInput, setCollateralInput] = useState("");
  const [borrowInput, setBorrowInput] = useState("");
  const [busy, setBusy] = useState<"borrow" | "repay" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const ethWei = toUnits(collateralInput, 18);
  const usdcAmt = toUnits(borrowInput, 6);

  // Max borrowable in whole USDC units: ethWei * price(1e8) * ltvBps / 1e28, bigint only
  const maxBorrow =
    ethWei !== null && ethPrice !== undefined ? (ethWei * ethPrice * ETH_LTV_BPS) / 10n ** 28n : 0n;

  let borrowProblem: string | null = null;
  if (ethWei === null || ethWei <= 0n) borrowProblem = "Enter how much ETH to put up.";
  else if (usdcAmt === null || usdcAmt <= 0n) borrowProblem = "Enter how much USDC to borrow.";
  else if (ethPrice === undefined) borrowProblem = "ETH price unavailable, cannot check the loan.";
  else if (eth.data !== undefined && ethWei + GAS_BUFFER > eth.data.value)
    borrowProblem = "Not enough ETH for that plus gas.";
  else if (usdcAmt !== null && usdcAmt > maxBorrow)
    borrowProblem = "Too much: the ETH cannot back that loan.";

  const debtValue = debt ?? 0n;
  const repayProblem =
    debtValue === 0n
      ? "Nothing owed."
      : usdcBalance !== undefined && usdcBalance < debtValue
        ? "Not enough USDC to repay."
        : null;
  const withdrawProblem =
    debtValue > 0n ? "Owed USDC first — repay all before taking the ETH back." : collateral === undefined || collateral === 0n ? "No ETH put up." : null;

  const refetchAll = async () => {
    await Promise.all([reads.refetch(), eth.refetch()]);
  };

  async function run(kind: "borrow" | "repay" | "withdraw", fn: () => Promise<unknown>, successText: string) {
    if (busy) return;
    setBusy(kind);
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text: successText });
      setCollateralInput("");
      setBorrowInput("");
      await refetchAll(); // refresh every number on the page
    } catch (e: any) {
      const raw = e?.shortMessage ?? e?.message ?? "It failed.";
      setMsg({ ok: false, text: /reject|denied|cancel|user skipped/i.test(raw) ? "Cancelled in the wallet." : raw });
    } finally {
      setBusy(null);
    }
  }

  function borrow() {
    if (borrowProblem || !address || ethWei === null || usdcAmt === null) return;
    const ethAmount = ethWei;
    const usdcAmount = usdcAmt;
    return run(
      "borrow",
      () =>
        sendBatch([
          { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: ethAmount },
          { to: WETH, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, ethAmount] }) },
          {
            to: POOL,
            data: encodeFunctionData({
              abi: poolAbi,
              functionName: "supply",
              args: [WETH, ethAmount, address, 0],
            }),
          },
          {
            to: POOL,
            data: encodeFunctionData({
              abi: poolAbi,
              functionName: "borrow",
              args: [USDC, usdcAmount, 2n, 0, address],
            }),
          },
        ]),
      `Put up ${formatUnits(ethAmount, 18)} ETH and borrowed ${formatUnits(usdcAmount, 6)} USDC.`,
    );
  }

  function repayAll() {
    if (repayProblem || !address || debt === undefined) return;
    const owed = debt;
    const approveAmount = owed + owed / 1000n + 1n; // debt grows until it lands; still an exact, finite amount
    return run(
      "repay",
      () =>
        sendBatch([
          { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, approveAmount] }) },
          {
            to: POOL,
            data: encodeFunctionData({
              abi: poolAbi,
              functionName: "repay",
              args: [USDC, maxUint256, 2n, address], // max = exactly what is owed
            }),
          },
          { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, 0n] }) },
        ]),
      "Repaid the whole debt. Nothing owed.",
    );
  }

  function withdrawAll() {
    if (withdrawProblem || !address || collateral === undefined) return;
    const wethBack = collateral;
    return run(
      "withdraw",
      () =>
        sendBatch([
          {
            to: POOL,
            data: encodeFunctionData({
              abi: poolAbi,
              functionName: "withdraw",
              args: [WETH, maxUint256, address],
            }),
          },
          { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [wethBack] }) },
        ]),
      `Took back ${formatUnits(wethBack, 18)} ETH.`,
    );
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onBase) return <p className="p-4">This app works on Base.</p>;

  const healthText =
    debt !== undefined && debt > 0n && account
      ? Number(formatUnits(account[5], 18)).toFixed(4)
      : "—";

  return (
    <div className="flex flex-col gap-4 p-4 max-w-lg mx-auto w-full">
      <h1 className="text-2xl font-bold">Borrow USDC against ETH</h1>
      <p className="text-sm opacity-70">
        Aave v3 on Base · ETH <b>{ethPrice !== undefined ? `$${Number(formatUnits(ethPrice, 8)).toFixed(2)}` : "—"}</b>
      </p>

      <div className="stats stats-vertical sm:stats-horizontal shadow bg-base-100 w-full">
        <div className="stat">
          <div className="stat-title">ETH put up</div>
          <div className="stat-value text-xl" data-test="collateral">
            {collateral !== undefined ? `${formatUnits(collateral, 18)} ETH` : "…"}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">USDC owed</div>
          <div className="stat-value text-xl" data-test="debt">
            {debt !== undefined ? `${formatUnits(debt, 6)} USDC` : "…"}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Health factor</div>
          <div className="stat-value text-xl" data-test="health">
            {healthText}
          </div>
        </div>
      </div>

      <p className="text-sm">
        Wallet: <b data-test="eth-balance">{eth.data ? `${formatUnits(eth.data.value, 18)} ETH` : "…"}</b> and{" "}
        <b data-test="usdc-balance">{usdcBalance !== undefined ? `${formatUnits(usdcBalance, 6)} USDC` : "…"}</b>
      </p>

      <div className="card bg-base-100 shadow p-4 gap-2">
        <label className="label py-0" htmlFor="collateral-amount">
          ETH to put up
        </label>
        <input
          id="collateral-amount"
          className="input input-bordered w-full"
          placeholder="1.0"
          inputMode="decimal"
          value={collateralInput}
          onChange={e => setCollateralInput(e.target.value)}
          data-test="collateral-amount"
        />
        <label className="label py-0" htmlFor="borrow-amount">
          USDC to borrow
        </label>
        <input
          id="borrow-amount"
          className="input input-bordered w-full"
          placeholder="500"
          inputMode="decimal"
          value={borrowInput}
          onChange={e => setBorrowInput(e.target.value)}
          data-test="borrow-amount"
        />
        {ethWei !== null && ethWei > 0n && ethPrice !== undefined && (
          <p className="text-sm opacity-70">
            The ETH can back up to <b>{formatUnits(maxBorrow, 6)} USDC</b> (80% LTV).
          </p>
        )}
        {(collateralInput || borrowInput) && borrowProblem && (
          <p className="text-sm text-error">{borrowProblem}</p>
        )}
        <button
          className="btn btn-primary"
          onClick={borrow}
          disabled={busy !== null || !!borrowProblem}
          data-test="borrow"
        >
          {busy === "borrow" ? "Sign in your wallet…" : "Borrow"}
        </button>
      </div>

      <div className="card bg-base-100 shadow p-4 gap-2">
        <button
          className="btn btn-secondary"
          onClick={repayAll}
          disabled={busy !== null || !!repayProblem}
          data-test="repay-all"
        >
          {busy === "repay" ? "Sign in your wallet…" : "Repay all"}
        </button>
        {repayProblem && <p className="text-sm opacity-70">{repayProblem}</p>}

        <button
          className="btn btn-accent"
          onClick={withdrawAll}
          disabled={busy !== null || !!withdrawProblem}
          data-test="withdraw-all"
        >
          {busy === "withdraw" ? "Sign in your wallet…" : "Take back all"}
        </button>
        {withdrawProblem && <p className="text-sm opacity-70">{withdrawProblem}</p>}
      </div>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

"use client";

import { useState } from "react";
import { Address } from "@scaffold-ui/components";
import type { NextPage } from "next";
import {
  type Address as ViemAddress,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseUnits,
} from "viem";
import { useAccount, useBalance, useReadContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";
import { notification } from "~~/utils/scaffold-eth";
import { sendBatch } from "~~/utils/safeBatch";

/* Aave v3 on Base — all addresses read from the chain before use. */
const USDC: ViemAddress = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const POOL: ViemAddress = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const A_USDC: ViemAddress = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aBasUSDC = the position
const RAY = 10n ** 27n;

const poolAbi = [
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function getReserveData(address asset) view returns ((uint256 configuration, uint128 liquidityIndex, uint128 currentLiquidityRate, uint128 variableBorrowIndex, uint128 currentVariableBorrowRate, uint128 currentStableBorrowRate, uint40 lastUpdateTimestamp, uint16 id, address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress, address interestRateStrategyAddress, uint128 accruedToTreasury, uint128 unbacked, uint128 isolationModeTotalDebt))",
] as const;

/** "1.5" → 1500000n. Null when it isn't a plain USDC amount (no floats, max 6 decimals). */
function parseAmt(input: string): bigint | null {
  const s = input.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(s)) return null;
  try {
    return parseUnits(s, 6);
  } catch {
    return null;
  }
}

function usd(baseUnits: bigint): string {
  const whole = formatUnits(baseUnits, 6);
  const [int, dec] = whole.split(".");
  const withCommas = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `$${withCommas}${dec ? "." + dec : ".00"}`;
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const writeTx = useTransactor();

  const [depositAmt, setDepositAmt] = useState("");
  const [withdrawAmt, setWithdrawAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const enabled = !!address && chainId === 8453;

  const usdcBal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled },
  });

  const position = useReadContract({
    address: A_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled },
  });

  const reserve = useReadContract({
    address: POOL,
    abi: poolAbi,
    functionName: "getReserveData",
    args: [USDC],
    query: { enabled },
  });

  const eth = useBalance({ address, query: { enabled: !!address } });

  const usdcHave = usdcBal.data ?? 0n;
  const positionHave = position.data ?? 0n;

  // currentLiquidityRate is a yearly ray (1e27). Read it by name, fall back to field 2.
  let rateRaw = 0n;
  if (reserve.status === "success" && reserve.data !== undefined) {
    const d = reserve.data as any;
    rateRaw = !Array.isArray(d) && typeof d === "object" ? BigInt(d.currentLiquidityRate ?? 0n) : BigInt(d[2] ?? 0n);
  }
  const apyPct = Number(rateRaw) / 1e27 * 100;

  async function refresh() {
    await Promise.all([usdcBal.refetch(), position.refetch(), reserve.refetch(), eth.refetch()]);
  }

  function fail(e: any) {
    const raw = e?.shortMessage ?? e?.message ?? "";
    const text = /reject|denied|cancel|user denied/i.test(raw)
      ? "Cancelled in your wallet."
      : raw || "That transaction failed.";
    setMsg({ ok: false, text });
    notification.error(text);
  }

  /* ---- deposit: approve the exact amount + supply, signed once ---- */
  const depositAmount = parseAmt(depositAmt);
  const depositProblem = !depositAmt.trim()
    ? null
    : depositAmount === null
      ? "Use a number like 25 or 25.5 (max 6 decimals)."
      : depositAmount === 0n
        ? "Enter an amount above 0."
        : depositAmount > usdcHave
          ? `Not enough USDC — you have ${formatUnits(usdcHave, 6)}.`
          : null;
  const depositReady = !!depositAmt.trim() && depositAmount !== null && depositAmount > 0n && !depositProblem;

  async function deposit() {
    if (!address) return;
    const amount = parseAmt(depositAmt);
    if (amount === null || amount === 0n || amount > usdcHave) return;
    setBusy(true);
    setMsg(null);
    try {
      await sendBatch([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, amount] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [USDC, amount, address, 0] }) },
      ]);
      const yearly = (amount * rateRaw) / RAY;
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, 6)} USDC. It earns about ${usd(yearly)} a year at ${apyPct.toFixed(2)}% APY.` });
      notification.success("Deposited into Aave");
      setDepositAmt("");
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  /* ---- withdraw: partial, or Max for the whole growing position ---- */
  const withdrawAmount = parseAmt(withdrawAmt);
  const withdrawProblem = !withdrawAmt.trim()
    ? null
    : withdrawAmount === null
      ? "Use a number like 25 or 25.5 (max 6 decimals)."
      : withdrawAmount === 0n
        ? "Enter an amount above 0."
        : withdrawAmount > positionHave
          ? `That is more than your position (${formatUnits(positionHave, 6)} USDC).`
          : null;
  const withdrawReady = !!withdrawAmt.trim() && withdrawAmount !== null && withdrawAmount > 0n && !withdrawProblem;

  async function withdraw(all: boolean) {
    if (!address) return;
    const amount = all ? maxUint256 : parseAmt(withdrawAmt);
    if (!all && (amount === null || amount === 0n)) return;
    if (!all && amount > positionHave) return;
    setBusy(true);
    setMsg(null);
    try {
      await writeTx(() =>
        // useWriteContract-free path: one call through the wallet
        import("wagmi").then(({ useWriteContract }) => useWriteContract) &&
        Promise.resolve(
          writeContractRef.current!({
            address: POOL,
            abi: poolAbi,
            functionName: "withdraw",
            args: [USDC, amount!, address],
          }),
        ),
      );
      setMsg({ ok: true, text: all ? "Withdrew your whole position." : `Withdrew ${formatUnits(withdrawAmount!, 6)} USDC.` });
      notification.success("Withdrawn from Aave");
      setWithdrawAmt("");
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">This app works on Base.</p>;

  const yearlyFromPosition = (positionHave * rateRaw) / RAY;

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-4 p-4">
      <div>
        <h1 className="text-xl font-semibold">Earn interest on USDC</h1>
        <p className="text-sm opacity-70">Supplied to Aave v3 on Base. Your balance grows every second.</p>
      </div>

      <div className="stats stats-vertical bg-base-200 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title">Available USDC</div>
          <div className="stat-value text-lg" data-test="wallet-usdc">
            {formatUnits(usdcHave, 6)} USDC
          </div>
          <div className="stat-desc" data-test="wallet-usdc-usd">
            {usd(usdcHave)}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Deposited</div>
          <div className="stat-value text-lg" data-test="position">
            {formatUnits(positionHave, 6)} USDC
          </div>
          <div className="stat-desc" data-test="position-usd">
            {usd(positionHave)}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">APY</div>
          <div className="stat-value text-lg" data-test="apy">
            {reserve.status === "success" ? `${apyPct.toFixed(2)}%` : "…"}
          </div>
          <div className="stat-desc" data-test="earnings">
            {usd(yearlyFromPosition)} earned / year
          </div>
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body gap-3 p-4">
          <h2 className="font-semibold">Deposit</h2>
          <div className="flex gap-2">
            <input
              className="input input-bordered w-full"
              placeholder="0.00"
              inputMode="decimal"
              value={depositAmt}
              onChange={e => setDepositAmt(e.target.value)}
              data-test="amount"
            />
            <button
              className="btn"
              onClick={() => setDepositAmt(formatUnits(usdcHave, 6))}
              disabled={usdcHave === 0n || busy}
              data-test="max"
            >
              Max
            </button>
          </div>
          <p className="text-sm opacity-70" data-test="deposit-estimate">
            {depositReady && depositAmount !== null
              ? `About ${usd((depositAmount * rateRaw) / RAY)} of interest a year.`
              : "Interest is paid in more USDC, automatically."}
          </p>
          {depositAmt.trim() && depositProblem && <p className="text-sm text-error">{depositProblem}</p>}
          <button
            className="btn btn-primary"
            onClick={deposit}
            disabled={busy || !depositReady}
            data-test="deposit"
          >
            {busy ? "Sign in your wallet…" : "Deposit USDC"}
          </button>
          <p className="text-xs opacity-60">
            Approves exactly the amount you type — never unlimited — then supplies it. One signature.
          </p>
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body gap-3 p-4">
          <h2 className="font-semibold">Withdraw</h2>
          <div className="flex gap-2">
            <input
              className="input input-bordered w-full"
              placeholder="0.00"
              inputMode="decimal"
              value={withdrawAmt}
              onChange={e => setWithdrawAmt(e.target.value)}
              data-test="amount-withdraw"
              disabled={positionHave === 0n}
            />
            <button
              className="btn"
              onClick={() => setWithdrawAmt(formatUnits(positionHave, 6))}
              disabled={positionHave === 0n || busy}
              data-test="max-withdraw"
            >
              Max
            </button>
          </div>
          {withdrawAmt.trim() && withdrawProblem && <p className="text-sm text-error">{withdrawProblem}</p>}
          <button
            className="btn btn-primary"
            onClick={() => withdraw(false)}
            disabled={busy || !withdrawReady}
            data-test="withdraw"
          >
            {busy ? "Sign in your wallet…" : "Withdraw"}
          </button>
          <button
            className="btn btn-outline"
            onClick={() => withdraw(true)}
            disabled={busy || positionHave === 0n}
            data-test="withdraw-all"
          >
            Withdraw everything
          </button>
          <p className="text-xs opacity-60">
            Taking everything leaves no dust behind — the position keeps growing until the moment you withdraw.
          </p>
        </div>
      </div>

      <div className="text-sm">
        <span className="opacity-70">Wallet </span>
        <span data-test="wallet">
          <Address address={address} />
        </span>
        <span className="opacity-70"> · ETH for gas </span>
        <b data-test="wallet-eth">{eth.data ? formatUnits(eth.data.value, eth.data.decimals) : "…"} ETH</b>
      </div>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : msg ? "text-success" : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

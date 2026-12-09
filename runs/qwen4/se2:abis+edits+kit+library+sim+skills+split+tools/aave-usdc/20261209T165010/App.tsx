"use client";

import { useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  parseAbi,
  parseUnits,
} from "viem";
import { useAccount, useReadContract } from "wagmi";
import { notification } from "~~/utils/scaffold-eth";
import { sendBatch } from "~~/utils/safeBatch";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base native USDC, 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool on Base
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aBasUSDC: the position

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
]);

const rateAbi = parseAbi([
  "function getReserveData(address asset) view returns ((uint256 configuration, uint128 liquidityIndex, uint128 currentLiquidityRate, uint128 variableBorrowIndex, uint128 currentVariableBorrowRate, uint128 currentStableBorrowRate, uint40 lastUpdateTimestamp, uint16 id, address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress, address interestRateStrategyAddress, uint128 accruedToTreasury, uint128 unbacked, uint128 isolationModeTotalDebt))",
]);

function trim(s: string) {
  // "1.500000" -> "1.5", "2.000000" -> "2"
  return s.replace(/\.?0+$/, "");
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const enabled = !!address && chainId === 8453;

  const walletBal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });

  const position = useReadContract({
    address: AUSDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });

  const reserve = useReadContract({
    address: POOL,
    abi: rateAbi,
    functionName: "getReserveData",
    args: [USDC],
    query: { enabled },
  });

  const [amt, setAmt] = useState("");
  const [isMax, setIsMax] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const have = walletBal.data ?? 0n;
  const pos = position.data ?? 0n;

  let amount = 0n;
  let parseError: string | null = null;
  if (amt.trim() !== "") {
    try {
      amount = parseUnits(amt.trim(), 6); // string -> bigint, never floats
    } catch {
      parseError = "Enter a USDC amount (up to 6 decimals).";
    }
  }

  const depositProblem =
    parseError ??
    (amt.trim() === ""
      ? null
      : amount <= 0n
        ? "Enter an amount."
        : amount > have
          ? `Only ${trim(formatUnits(have, 6))} USDC in the wallet.`
          : null);

  const withdrawProblem =
    parseError ??
    (amt.trim() === ""
      ? null
      : amount <= 0n
        ? "Enter an amount."
        : !isMax && amount > pos
          ? `Only ${trim(formatUnits(pos, 6))} USDC deposited.`
          : null);

  let apyText = "—";
  try {
    const rate = reserve.data?.currentLiquidityRate ?? 0n;
    const pct = (Number(rate) / 1e27) * 100;
    apyText = pct > 0 ? `${pct.toFixed(4)}%` : "—";
  } catch {
    apyText = "—";
  }

  function fillMax() {
    setAmt(trim(formatUnits(pos, 6)));
    setIsMax(true);
    setMsg(null);
  }

  async function deposit() {
    if (!address || busy || depositProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      // One user action: approve the exact amount, then supply — signed once.
      await sendBatch([
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [POOL, amount],
          }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "supply",
            args: [USDC, amount, address, 0],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Deposited ${trim(formatUnits(amount, 6))} USDC. It earns interest now.` });
      notification.success("Deposit landed");
      setAmt("");
      setIsMax(false);
      await Promise.all([walletBal.refetch(), position.refetch(), reserve.refetch()]);
    } catch (e: any) {
      const text = /reject|denied|cancel|user/i.test(e?.shortMessage ?? e?.message ?? "")
        ? "Cancelled in the wallet."
        : (e?.shortMessage ?? "The deposit failed.");
      setMsg({ ok: false, text });
      notification.error(text);
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!address || busy || withdrawProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      // Read the position again just before sending: it grows with interest, so
      // this never leaves the typed amount short and takes everything on Max.
      const fresh = await position.refetch();
      const live = fresh.data ?? pos;
      const out = isMax || amount >= live ? live : amount;
      if (out <= 0n) throw new Error("Nothing deposited.");
      await sendBatch([
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "withdraw",
            args: [USDC, out, address],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Withdrew ${trim(formatUnits(out, 6))} USDC back to the wallet.` });
      notification.success("Withdrawal landed");
      setAmt("");
      setIsMax(false);
      await Promise.all([walletBal.refetch(), position.refetch(), reserve.refetch()]);
    } catch (e: any) {
      const text = /reject|denied|cancel|user/i.test(e?.shortMessage ?? e?.message ?? "")
        ? "Cancelled in the wallet."
        : (e?.shortMessage ?? "The withdrawal failed.");
      setMsg({ ok: false, text });
      notification.error(text);
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">This app works on Base.</p>;

  const problem = depositProblem || withdrawProblem;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <div className="card bg-base-100 shadow">
        <div className="card-body">
          <h2 className="card-title text-lg">USDC savings on Aave</h2>
          <div className="stats stats-vertical w-full">
            <div className="stat py-2">
              <div className="stat-title">In your wallet</div>
              <div className="stat-value text-xl">
                <b data-test="wallet-balance">{trim(formatUnits(have, 6))} USDC</b>
              </div>
            </div>
            <div className="stat py-2">
              <div className="stat-title">Deposited in Aave</div>
              <div className="stat-value text-xl">
                <b data-test="position">{trim(formatUnits(pos, 6))} USDC</b>
              </div>
            </div>
            <div className="stat py-2">
              <div className="stat-title">Supply APY</div>
              <div className="stat-value text-xl">
                <b data-test="apy">{apyText}</b>
              </div>
            </div>
          </div>
          {have === 0n && (
            <p className="text-sm opacity-70">
              This wallet holds no USDC on Base. Send some to it to try a deposit.
            </p>
          )}
        </div>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-sm opacity-70">Amount (USDC)</span>
        <div className="flex gap-2">
          <input
            className="input input-bordered w-full"
            placeholder="0.00"
            inputMode="decimal"
            value={amt}
            data-test="amount"
            onChange={e => {
              setAmt(e.target.value);
              setIsMax(false);
              setMsg(null);
            }}
          />
          <button
            type="button"
            className="btn"
            onClick={fillMax}
            disabled={pos <= 0n || busy}
            data-test="max"
          >
            Max
          </button>
        </div>
      </label>

      <div className="flex gap-2">
        <button
          className="btn btn-primary flex-1"
          onClick={deposit}
          disabled={busy || !!depositProblem}
          data-test="deposit"
        >
          {busy ? "Sign in your wallet…" : "Deposit"}
        </button>
        <button
          className="btn btn-secondary flex-1"
          onClick={withdraw}
          disabled={busy || !!withdrawProblem}
          data-test="withdraw"
        >
          {busy ? "Sign in your wallet…" : "Withdraw"}
        </button>
      </div>

      {problem && <p className="text-sm opacity-70">{problem}</p>}

      <div
        data-test="result"
        className={msg ? (msg.ok ? "text-success" : "text-error") : ""}
      >
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;


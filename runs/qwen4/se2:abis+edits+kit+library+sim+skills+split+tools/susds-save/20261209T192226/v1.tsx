"use client";

import { useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  encodeFunctionData,
  formatUnits,
  parseUnits,
} from "viem";
import { useAccount, useReadContracts } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";
import { notification } from "~~/utils/scaffold-eth";

const USDS: Address = "0xdC035D45d973E3EC169d2276DDab16f1e407384F"; // 18 decimals
const SUSDS: Address = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"; // Sky savings vault, 18 decimals
const SECONDS_PER_YEAR = 31_536_000n;

const usdsAbi = [
  "function balanceOf(address owner) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
] as const;

const sUsdsAbi = [
  "function balanceOf(address account) view returns (uint256)",
  "function maxWithdraw(address owner) view returns (uint256)",
  "function ssr() view returns (uint256)",
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)",
] as const;

/** percent per year, scaled by 1e4 so we never touch floats */
function savingsRatePct(ssr: bigint): { text: string } | null {
  const base = ssr >= 10n ** 27n ? 10n ** 27n : 10n ** 18n;
  const diff = ssr > base ? ssr - base : 0n;
  const scaled = (diff * SECONDS_PER_YEAR * 1_000_000n) / base; // percent * 1e4
  const whole = scaled / 10_000n;
  const frac = (scaled % 10_000n).toString().padStart(4, "0");
  return { text: `${whole.toString()}.${frac}%` };
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const [amount, setAmount] = useState("");
  const [allMode, setAllMode] = useState(false);
  const [busy, setBusy] = useState<"" | "deposit" | "withdraw">("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const reads = useReadContracts({
    allowFailure: true,
    contracts: useMemo(
      () =>
        address
          ? [
              { address: USDS, abi: usdsAbi, functionName: "balanceOf", args: [address] },
              { address: SUSDS, abi: sUsdsAbi, functionName: "balanceOf", args: [address] },
              { address: SUSDS, abi: sUsdsAbi, functionName: "maxWithdraw", args: [address] },
              { address: SUSDS, abi: sUsdsAbi, functionName: "ssr" },
            ]
          : [],
      [address],
    ),
    query: { enabled: !!address && chainId === 1 },
  });

  const walletUsds = reads.data?.[0]?.status === "success" ? reads.data[0].result : undefined;
  const shares = reads.data?.[1]?.status === "success" ? reads.data[1].result : undefined;
  const position = reads.data?.[2]?.status === "success" ? reads.data[2].result : undefined;
  const ssr = reads.data?.[3]?.status === "success" ? reads.data[3].result : undefined;
  const rate = ssr !== undefined ? savingsRatePct(ssr) : null;

  const have = walletUsds ?? 0n;

  let typed: bigint | null = null;
  const raw = amount.trim();
  if (raw !== "") {
    if (/^\d*\.?\d*$/.test(raw) && raw !== ".") {
      try {
        typed = parseUnits(raw, 18);
      } catch {
        typed = null;
      }
    }
  }

  const pos = position ?? 0n;
  const amt = allMode ? pos : typed;

  const depositProblem =
    amt === null || typed === null
      ? "Enter an amount."
      : typed === 0n
        ? "Enter an amount."
        : typed > have
          ? "Not enough USDS."
          : null;

  const withdrawProblem =
    amt === null
      ? "Enter an amount."
      : amt === 0n
        ? "Enter an amount."
        : amt > pos + pos / 1000n + 1n
          ? "More than you have in savings."
          : null;

  function describe(e: unknown): string {
    const m = (e as any)?.shortMessage ?? (e as any)?.message ?? "";
    if (/reject|denied|cancel|user denied/i.test(m)) return "Cancelled in your wallet.";
    return (m as string).split("\n")[0] || "The transaction failed.";
  }

  async function run(kind: "deposit" | "withdraw") {
    if (!address) return;
    setBusy(kind);
    setMsg(null);
    try {
      if (kind === "deposit") {
        const value = typed as bigint;
        await sendBatch([
          {
            to: USDS,
            data: encodeFunctionData({
              abi: usdsAbi,
              functionName: "approve",
              args: [SUSDS, value], // exact amount, never unlimited
            }),
          },
          {
            to: SUSDS,
            data: encodeFunctionData({
              abi: sUsdsAbi,
              functionName: "deposit",
              args: [value, address],
            }),
          },
        ]);
        setMsg({ ok: true, text: `Deposited ${formatUnits(value, 18)} USDS.` });
        notification.success("Deposit landed.");
      } else {
        const value = amt as bigint;
        if (allMode || value === pos) {
          const wholeShares = shares ?? 0n;
          if (wholeShares === 0n) throw new Error("Nothing in savings.");
          await sendBatch([
            {
              to: SUSDS,
              data: encodeFunctionData({
                abi: sUsdsAbi,
                functionName: "redeem",
                args: [wholeShares, address, address],
              }),
            },
          ]);
          setMsg({ ok: true, text: "Withdrew your whole savings position." });
        } else {
          await sendBatch([
            {
              to: SUSDS,
              data: encodeFunctionData({
                abi: sUsdsAbi,
                functionName: "withdraw",
                args: [value, address, address],
              }),
            },
          ]);
          setMsg({ ok: true, text: `Withdrew ${formatUnits(value, 18)} USDS.` });
        }
        notification.success("Withdrawal landed.");
      }
      setAmount("");
      setAllMode(false);
    } catch (e) {
      const text = describe(e);
      setMsg({ ok: false, text });
      notification.error(text);
    } finally {
      setBusy("");
      await Promise.all([
        reads.refetch(),
      ]);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  const loading = reads.status === "pending";

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Sky Savings — USDS</h1>

      <div className="stats stats-vertical bg-base-200 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title">In wallet</div>
          <div className="stat-value text-lg" data-test="wallet-balance">
            {loading ? "…" : `${formatUnits(have, 18)} USDS`}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">In savings</div>
          <div className="stat-value text-lg" data-test="position">
            {loading ? "…" : `${formatUnits(pos, 18)} USDS`}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Rate (APY)</div>
          <div className="stat-value text-lg" data-test="rate">
            {loading ? "…" : rate ? rate.text : "—"}
          </div>
        </div>
      </div>

      {shares !== undefined && shares > 0n && (
        <p className="text-sm opacity-70">
          Shares held: {formatUnits(shares, 18)}
        </p>
      )}

      <label className="flex flex-col gap-1">
        <span className="text-sm opacity-70">USDS amount</span>
        <input
          className="input input-bordered w-full"
          placeholder="0.00"
          inputMode="decimal"
          value={amount}
          onChange={e => {
            setAmount(e.target.value);
            setAllMode(false);
          }}
          data-test="amount"
        />
      </label>

      <button
        className="btn btn-ghost btn-sm self-start"
        onClick={() => {
          setAmount(formatUnits(pos, 18));
          setAllMode(true);
        }}
        disabled={pos === 0n}
        data-test="max"
      >
        Max
      </button>

      <button
        className="btn btn-primary"
        onClick={() => run("deposit")}
        disabled={busy !== "" || !!depositProblem}
        data-test="deposit"
      >
        {busy === "deposit" ? (
          <>
            <span className="loading loading-spinner loading-xs" /> Signing in your wallet…
          </>
        ) : (
          "Deposit"
        )}
      </button>

      <button
        className="btn btn-secondary"
        onClick={() => run("withdraw")}
        disabled={busy !== "" || !!withdrawProblem}
        data-test="withdraw"
      >
        {busy === "withdraw" ? (
          <>
            <span className="loading loading-spinner loading-xs" /> Signing in your wallet…
          </>
        ) : (
          "Withdraw"
        )}
      </button>

      {(amount !== "" || allMode) && (depositProblem || withdrawProblem) && (
        <p className="text-sm text-error">{depositProblem ?? withdrawProblem}</p>
      )}

      <div data-test="result" className={msg ? (msg.ok ? "text-success" : "text-error") : "hidden"}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

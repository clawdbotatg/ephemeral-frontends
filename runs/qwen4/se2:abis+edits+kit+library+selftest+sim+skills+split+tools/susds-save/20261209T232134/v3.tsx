"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, encodeFunctionData, erc20Abi, formatUnits, parseAbi } from "viem";
import { useAccount, useReadContracts } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";
import { notification } from "~~/utils/scaffold-eth";

const USDS: Address = "0xdC035D45d973E3EC169d2276DDab16f1e407384F"; // Ethereum mainnet, 18 decimals
const SUSDS: Address = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"; // sUSDS ERC-4626 vault over USDS

const susdsAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function maxWithdraw(address) view returns (uint256)",
  "function ssr() view returns (uint256)",
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)",
]);

/** "1.5" -> 1500000000000000000n. Pure string math: no floats ever touch an on-chain amount. */
function parseCoins(input: string, decimals = 18): bigint | null {
  const t = input.trim();
  if (t === "" || !/^\d*\.?\d*$/.test(t)) return null;
  const [whole = "", frac = ""] = t.split(".");
  if (frac.length > decimals) return null;
  const padded = (frac + "0".repeat(decimals)).slice(0, decimals);
  try {
    return BigInt(whole === "" ? "0" : whole) * 10n ** BigInt(decimals) + BigInt(padded);
  } catch {
    return null;
  }
}

/** sUSDS.ssR is a per-second growth factor in ray (1e27). Turn it into a compounded yearly percent. */
function savingsRatePct(ssr: bigint): number {
  const perSecond = Number(ssr) / 1e27;
  if (!(perSecond > 0)) return 0;
  return (Math.exp(Math.log(perSecond) * 31_536_000) - 1) * 100;
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const ready = !!address && chainId === 1;

  const reads = useReadContracts({
    contracts: [
      { address: USDS, abi: erc20Abi, functionName: "balanceOf", args: address ? [address] : undefined },
      { address: SUSDS, abi: susdsAbi, functionName: "balanceOf", args: address ? [address] : undefined },
      { address: SUSDS, abi: susdsAbi, functionName: "maxWithdraw", args: address ? [address] : undefined },
      { address: SUSDS, abi: susdsAbi, functionName: "ssr" },
      { address: USDS, abi: erc20Abi, functionName: "allowance", args: address ? [address, SUSDS] : undefined },
    ],
    query: { enabled: ready },
  });

  const data = reads.data;
  const ok = (i: number) => data?.[i]?.status === "success";
  const walletUsds = data && ok(0) ? (data[0].result as bigint) : 0n;
  const shares = data && ok(1) ? (data[1].result as bigint) : 0n;
  const position = data && ok(2) ? (data[2].result as bigint) : 0n;
  const ssr = data && ok(3) ? (data[3].result as bigint) : 0n;
  const allowance = data && ok(4) ? (data[4].result as bigint) : 0n;

  const [amt, setAmt] = useState("");
  const [usedMax, setUsedMax] = useState(false);
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const amount = parseCoins(amt);
  const needsApprove = amount !== null && amount > allowance;

  let problem: string | null = null;
  if (amt !== "" && amount === null) problem = "Use a number, like 1.5";
  else if (amount !== null && amount === 0n) problem = "Enter an amount.";

  const depositProblem =
    amount === null || amount === 0n
      ? problem ?? "Enter an amount."
      : amount > walletUsds
        ? `Not enough USDS. You have ${formatUnits(walletUsds, 18)} USDS.`
        : null;

  const withdrawProblem =
    amount === null || amount === 0n
      ? problem ?? "Enter an amount."
      : position === 0n
        ? "You have nothing in savings yet."
        : amount > position
          ? `You only have ${formatUnits(position, 18)} USDS in savings.`
          : !usedMax && shares < amount
            ? "Not enough sUSDS shares for that."
            : null;

  function humanError(e: unknown): string {
    const m = (e as any)?.message ?? String(e ?? "");
    if (/reject|denied|cancel|user denied/i.test(m)) return "You cancelled it.";
    return (e as any)?.shortMessage ?? "It failed. Nothing was sent.";
  }

  async function refresh() {
    await Promise.all([
      reads.refetch(),
    ]);
  }

  async function deposit() {
    if (!address || depositProblem || amount === null || busy) return;
    setBusy("deposit");
    setMsg(null);
    try {
      const calls = [];
      if (needsApprove) {
        calls.push({
          to: USDS,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [SUSDS, amount] }),
        });
      }
      calls.push({
        to: SUSDS,
        data: encodeFunctionData({ abi: susdsAbi, functionName: "deposit", args: [amount, address] }),
      });
      await sendBatch(calls);
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, 18)} USDS. It earns the savings rate.` });
      notification.success("Deposited");
      setAmt("");
      setUsedMax(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
    } finally {
      setBusy(null);
    }
  }

  async function withdraw() {
    if (!address || withdrawProblem || amount === null || busy) return;
    setBusy("withdraw");
    setMsg(null);
    try {
      let data: `0x${string}`;
      if (usedMax) {
        // Take everything: redeem the shares (a plain withdraw leaves dust while interest grows).
        data = encodeFunctionData({ abi: susdsAbi, functionName: "redeem", args: [shares, address, address] });
      } else {
        data = encodeFunctionData({ abi: susdsAbi, functionName: "withdraw", args: [amount, address, address] });
      }
      await sendBatch([{ to: SUSDS, data }]);
      setMsg({ ok: true, text: `Withdrew ${formatUnits(amount, 18)} USDS back to your wallet.` });
      notification.success("Withdrawn");
      setAmt("");
      setUsedMax(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
    } finally {
      setBusy(null);
    }
  }

  function pressMax() {
    if (position === 0n) {
      setMsg({ ok: false, text: "You have nothing in savings yet." });
      return;
    }
    setAmt(formatUnits(position, 18)); // full wei precision, string only
    setUsedMax(true);
    setMsg(null);
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <div className="stats stats-vertical shadow bg-base-100">
        <div className="stat py-3">
          <div className="stat-title text-xs">USDS in your wallet</div>
          <div className="stat-value text-xl">
            <b data-test="wallet-balance">{formatUnits(walletUsds, 18)} USDS</b>
          </div>
        </div>
        <div className="stat py-3">
          <div className="stat-title text-xs">In savings now</div>
          <div className="stat-value text-xl">
            <b data-test="position">{formatUnits(position, 18)} USDS</b>
          </div>
          <div className="stat-desc text-xs">
            <span data-test="shares">{formatUnits(shares, 18)} sUSDS</span>
          </div>
        </div>
        <div className="stat py-3">
          <div className="stat-title text-xs">Savings rate</div>
          <div className="stat-value text-xl">
            {ssr > 0n ? (
              <b data-test="rate">{savingsRatePct(ssr).toFixed(4)} %</b>
            ) : (
              <span className="loading loading-spinner loading-sm" />
            )}
          </div>
          <div className="stat-desc text-xs">per year, compounding</div>
        </div>
      </div>

      <label className="form-control w-full">
        <span className="label-text text-xs mb-1">Amount (USDS)</span>
        <input
          className="input input-bordered w-full"
          placeholder="0.00"
          inputMode="decimal"
          value={amt}
          onChange={e => {
            setAmt(e.target.value);
            setUsedMax(false);
            setMsg(null);
          }}
          data-test="amount"
        />
      </label>

      {problem && <p className="text-sm text-error">{problem}</p>}
      {!problem && needsApprove && amount !== null && (
        <p className="text-xs opacity-70">Approves exactly {formatUnits(amount, 18)} USDS for this deposit.</p>
      )}

      <div className="flex gap-2">
        <button className="btn btn-primary flex-1" onClick={deposit} disabled={busy !== null || !!depositProblem} data-test="deposit">
          {busy === "deposit" ? "Sign in your wallet…" : "Deposit"}
        </button>
        <button
          className="btn btn-secondary flex-1"
          onClick={withdraw}
          disabled={busy !== null || !!withdrawProblem}
          data-test="withdraw"
        >
          {busy === "withdraw" ? "Sign in your wallet…" : "Withdraw"}
        </button>
      </div>

      <button className="btn btn-ghost btn-sm" onClick={pressMax} disabled={busy !== null || position === 0n} data-test="max">
        Max
      </button>

      <div data-test="result" className={msg && !msg.ok ? "text-error text-sm" : "text-success text-sm"} role="status">
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

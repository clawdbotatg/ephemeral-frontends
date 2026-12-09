"use client";

import { useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  parseUnits,
} from "viem";
import { useAccount, useReadContracts } from "wagmi";
import { notification } from "~~/utils/scaffold-eth";
import { sendBatch } from "~~/utils/safeBatch";

const USDS: Address = "0xdC035D45d973E3EC169d2276DDab16f1e407384F"; // Ethereum, 18 decimals
const SUSDS: Address = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"; // ERC-4626 vault over USDS

const usdsAbi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "value", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

const susdsAbi = [
  {
    type: "function",
    name: "asset",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "maxWithdraw",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "ssr",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "deposit",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
    ],
    outputs: [{ name: "shares", type: "uint256" }],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ name: "shares", type: "uint256" }],
  },
] as const;

const RAY = 10n ** 27n;
const SECONDS_PER_YEAR = 31_536_000;

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState<null | "deposit" | "withdraw">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const reads = useReadContracts({
    contracts: address
      ? [
          { address: USDS, abi: usdsAbi, functionName: "balanceOf", args: [address] },
          { address: SUSDS, abi: susdsAbi, functionName: "maxWithdraw", args: [address] },
          { address: SUSDS, abi: susdsAbi, functionName: "ssr" },
        ]
      : [],
    query: { enabled: !!address },
  });

  const usds =
    reads.data?.[0]?.status === "success" ? (reads.data[0].result as bigint) : 0n;
  const position =
    reads.data?.[1]?.status === "success" ? (reads.data[1].result as bigint) : 0n;
  const ssr =
    reads.data?.[2]?.status === "success" ? (reads.data[2].result as bigint) : 0n;

  const rate = useMemo(() => {
    if (ssr < RAY) return null;
    const factor = Number(ssr) / Number(RAY);
    return (Math.exp(Math.log(factor) * SECONDS_PER_YEAR) - 1) * 100;
  }, [ssr]);

  // "1.5" → wei, as a string, never through a float
  let amount = 0n;
  let amountError: string | null = null;
  if (amt.trim() !== "") {
    if (!/^\d+(\.\d+)?$/.test(amt.trim())) {
      amountError = "Use a number like 1.5";
    } else {
      try {
        amount = parseUnits(amt.trim(), 18);
      } catch {
        amountError = "Use a number like 1.5";
      }
    }
  }

  const problem =
    amountError ?? (amount > 0n ? null : "Enter an amount.");

  const depositProblem = problem ?? (amount > usds ? "Not enough USDS." : null);
  const withdrawProblem = problem ?? (amount > position ? "That is more than you have in savings." : null);

  const busyNow = busy !== null;

  async function run(kind: "deposit" | "withdraw", issue: string | null) {
    if (busyNow || issue) return;
    setBusy(kind);
    setMsg(null);
    try {
      if (kind === "deposit") {
        await sendBatch([
          {
            to: USDS,
            data: encodeFunctionData({
              abi: usdsAbi,
              functionName: "approve",
              args: [SUSDS, amount],
            }),
          },
          {
            to: SUSDS,
            data: encodeFunctionData({
              abi: susdsAbi,
              functionName: "deposit",
              args: [amount, address as Address],
            }),
          },
        ]);
      } else {
        await sendBatch([
          {
            to: SUSDS,
            data: encodeFunctionData({
              abi: susdsAbi,
              functionName: "withdraw",
              args: [amount, address as Address, address as Address],
            }),
          },
        ]);
      }
      setMsg({
        ok: true,
        text:
          kind === "deposit"
            ? `Deposited ${formatUnits(amount, 18)} USDS into savings.`
            : `Withdrew ${formatUnits(amount, 18)} USDS.`,
      });
      notification.success(kind === "deposit" ? "Deposited" : "Withdrew");
      setAmt("");
    } catch (e: any) {
      const raw = e?.shortMessage ?? e?.message ?? "";
      const text = /reject|denied|cancel|user/i.test(raw)
        ? "Cancelled in your wallet."
        : raw || "It failed.";
      setMsg({ ok: false, text });
      notification.error(text);
    } finally {
      setBusy(null);
      await Promise.all([reads.refetch()]);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 mx-auto w-full max-w-md">
      <h1 className="text-2xl font-bold">Sky Savings</h1>

      <div className="stats stats-vertical sm:stats-horizontal bg-base-200 shadow w-full">
        <div className="stat">
          <div className="stat-title">USDS balance</div>
          <div className="stat-value text-xl" data-test="wallet-balance">
            {formatUnits(usds, 18)} USDS
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">In savings</div>
          <div className="stat-value text-xl" data-test="position">
            {formatUnits(position, 18)} USDS
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Savings rate</div>
          <div className="stat-value text-xl" data-test="rate">
            {rate === null ? "—" : `${rate.toFixed(4)} %`}
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <label className="text-sm opacity-70" htmlFor="amount">
          Amount (USDS)
        </label>
        <div className="flex gap-2">
          <input
            id="amount"
            className="input input-bordered w-full"
            placeholder="0.00"
            inputMode="decimal"
            value={amt}
            onChange={e => setAmt(e.target.value)}
            data-test="amount"
          />
          <button
            className="btn"
            onClick={() => setAmt(position > 0n ? formatUnits(position, 18) : "0")}
            disabled={busyNow || position <= 0n}
            data-test="max"
          >
            Max
          </button>
        </div>
        {(amt.trim() !== "" || amt) && (amountError || problem) && (
          <p className="text-sm text-error">{amountError ?? problem}</p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        {amt.trim() !== "" && amount > 0n && !depositProblem && (
          <p className="text-sm opacity-70">
            Deposit needs {formatUnits(amount, 18)} USDS approved and in your wallet.
          </p>
        )}
        {amt.trim() !== "" && amount > 0n && !withdrawProblem && (
          <p className="text-sm opacity-70">
            You can take out up to {formatUnits(position, 18)} USDS.
          </p>
        )}
        {amt.trim() !== "" && amount > 0n && withdrawProblem && (
          <p className="text-sm text-error">{withdrawProblem}</p>
        )}
        {amt.trim() !== "" && amount > 0n && depositProblem && (
          <p className="text-sm text-error">{depositProblem}</p>
        )}
      </div>

      <div className="flex gap-2">
        <button
          className="btn btn-primary flex-1"
          onClick={() => run("deposit", depositProblem)}
          disabled={busyNow || !!depositProblem}
          data-test="deposit"
        >
          {busy === "deposit" ? (
            <span className="loading loading-spinner loading-sm" />
          ) : null}
          {busy === "deposit" ? "Sign in your wallet…" : "Deposit"}
        </button>
        <button
          className="btn flex-1"
          onClick={() => run("withdraw", withdrawProblem)}
          disabled={busyNow || !!withdrawProblem}
          data-test="withdraw"
        >
          {busy === "withdraw" ? (
            <span className="loading loading-spinner loading-sm" />
          ) : null}
          {busy === "withdraw" ? "Sign in your wallet…" : "Withdraw"}
        </button>
      </div>

      <div
        className={msg ? (msg.ok ? "alert alert-success" : "alert alert-error") : ""}
        data-test="result"
      >
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

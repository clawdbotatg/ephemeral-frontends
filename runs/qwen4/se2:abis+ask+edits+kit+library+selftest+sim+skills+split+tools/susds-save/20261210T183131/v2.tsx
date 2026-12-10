"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, encodeFunctionData, erc20Abi, formatUnits, parseUnits } from "viem";
import { useAccount, useReadContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

const USDS: Address = "0xdC035D45d973E3EC169d2276DDab16f1e407384F";
const SUSDS: Address = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD";

const SUSDS_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "convertToAssets",
    stateMutability: "view",
    inputs: [{ name: "shares", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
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
    name: "previewDeposit",
    stateMutability: "view",
    inputs: [{ name: "assets", type: "uint256" }],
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
  {
    type: "function",
    name: "redeem",
    stateMutability: "nonpayable",
    inputs: [
      { name: "shares", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ name: "assets", type: "uint256" }],
  },
  {
    type: "function",
    name: "ssr",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const SECONDS_PER_YEAR = 31536000;

function apyText(ssr: bigint | undefined): string {
  if (ssr === undefined || ssr <= 0n) return "—";
  const perSecond = Number(ssr) / 1e27;
  if (!Number.isFinite(perSecond) || perSecond <= 0) return "—";
  const apy = (Math.exp(Math.log(perSecond) * SECONDS_PER_YEAR) - 1) * 100;
  if (!Number.isFinite(apy)) return "—";
  return `${apy.toFixed(2)}%`;
}

function shortError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e ?? "");
  if (/reject|denied|cancel/i.test(raw)) return "Cancelled.";
  const anyE = e as { shortMessage?: string } | null;
  return anyE?.shortMessage || raw || "It failed.";
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const enabled = !!address;

  const usdsBal = useReadContract({
    address: USDS,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled },
  });

  const shares = useReadContract({
    address: SUSDS,
    abi: SUSDS_ABI,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled },
  });

  const position = useReadContract({
    address: SUSDS,
    abi: SUSDS_ABI,
    functionName: "convertToAssets",
    args: [shares.data ?? 0n],
    query: { enabled, refetchInterval: 15000 },
  });

  const maxOut = useReadContract({
    address: SUSDS,
    abi: SUSDS_ABI,
    functionName: "maxWithdraw",
    args: address ? [address] : undefined,
    query: { enabled, refetchInterval: 15000 },
  });

  const ssr = useReadContract({
    address: SUSDS,
    abi: SUSDS_ABI,
    functionName: "ssr",
    query: { enabled, refetchInterval: 60000 },
  });

  const [depAmt, setDepAmt] = useState("");
  const [wdAmt, setWdAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const walletUsds = usdsBal.data ?? 0n;
  const myShares = shares.data ?? 0n;
  const myPosition = position.data ?? 0n;
  const takeOutNow = maxOut.data ?? 0n;

  const depText = depAmt.trim();
  const wdText = wdAmt.trim();

  let depositWei = 0n;
  let depositValid = true;
  if (depText !== "") {
    try {
      depositWei = parseUnits(depText, 18);
    } catch {
      depositValid = false;
    }
  }

  let withdrawWei = 0n;
  let withdrawValid = true;
  if (wdText !== "") {
    try {
      withdrawWei = parseUnits(wdText, 18);
    } catch {
      withdrawValid = false;
    }
  }

  const depositShares = depositWei > 0n ? depositWei : undefined;
  const preview = useReadContract({
    address: SUSDS,
    abi: SUSDS_ABI,
    functionName: "previewDeposit",
    args: [depositShares ?? 0n],
    query: { enabled: enabled && depositShares !== undefined },
  });

  let depositProblem: string | null = null;
  if (depText !== "") {
    if (!depositValid) depositProblem = "Enter a number.";
    else if (depositWei <= 0n) depositProblem = "Enter an amount.";
    else if (depositWei > walletUsds) depositProblem = "Not enough USDS.";
  }

  let withdrawProblem: string | null = null;
  if (wdText !== "") {
    if (!withdrawValid) withdrawProblem = "Enter a number.";
    else if (withdrawWei <= 0n) withdrawProblem = "Enter an amount.";
    else if (withdrawWei > myPosition) withdrawProblem = "More than your position.";
    else if (withdrawWei > takeOutNow) withdrawProblem = "More than the vault can pay out now.";
  }

  const refetchAll = () => {
    usdsBal.refetch();
    shares.refetch();
    position.refetch();
    maxOut.refetch();
    ssr.refetch();
    preview.refetch();
  };

  async function deposit() {
    if (!address || depositProblem !== null || depositWei <= 0n) return;
    setBusy(true);
    setMsg(null);
    try {
      await sendBatch([
        {
          to: USDS,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [SUSDS, depositWei],
          }),
        },
        {
          to: SUSDS,
          data: encodeFunctionData({
            abi: SUSDS_ABI,
            functionName: "deposit",
            args: [depositWei, address],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Deposited ${formatUnits(depositWei, 18)} USDS.` });
      setDepAmt("");
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: shortError(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!address || withdrawProblem !== null || withdrawWei <= 0n) return;
    setBusy(true);
    setMsg(null);
    try {
      await sendBatch([
        {
          to: SUSDS,
          data: encodeFunctionData({
            abi: SUSDS_ABI,
            functionName: "withdraw",
            args: [withdrawWei, address, address],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Withdrew ${formatUnits(withdrawWei, 18)} USDS.` });
      setWdAmt("");
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: shortError(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdrawAll() {
    if (!address || myShares <= 0n) return;
    setBusy(true);
    setMsg(null);
    try {
      const fresh = await shares.refetch();
      const liveShares = (fresh.data ?? myShares) as bigint;
      if (liveShares <= 0n) {
        setMsg({ ok: false, text: "No sUSDS to withdraw." });
        return;
      }
      await sendBatch([
        {
          to: SUSDS,
          data: encodeFunctionData({
            abi: SUSDS_ABI,
            functionName: "redeem",
            args: [liveShares, address, address],
          }),
        },
      ]);
      setMsg({ ok: true, text: "Withdrew your whole position." });
      setWdAmt("");
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: shortError(e) });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-lg mx-auto w-full">
      <h1 className="text-xl font-semibold">Sky Savings Rate on USDS</h1>

      <div className="stats stats-vertical sm:stats-horizontal shadow bg-base-100 w-full">
        <div className="stat">
          <div className="stat-title">Wallet USDS</div>
          <div className="stat-value text-lg" data-test="wallet-usds">
            {formatUnits(walletUsds, 18)} USDS
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Earning</div>
          <div className="stat-value text-lg" data-test="position">
            {formatUnits(myPosition, 18)} USDS
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Rate</div>
          <div className="stat-value text-lg" data-test="apy">
            {apyText(ssr.data)}
          </div>
        </div>
      </div>

      <p className="text-sm opacity-70">
        <span data-test="shares">{formatUnits(myShares, 18)} sUSDS</span> shares
      </p>

      <div className="card bg-base-100 shadow p-4 flex flex-col gap-3">
        <div className="font-medium">Deposit USDS</div>
        <div className="flex gap-2">
          <input
            className="input input-bordered w-full"
            inputMode="decimal"
            placeholder="0.0"
            value={depAmt}
            onChange={e => setDepAmt(e.target.value)}
            data-test="amount"
          />
          <button
            type="button"
            className="btn"
            onClick={() => setDepAmt(formatUnits(walletUsds, 18))}
            disabled={walletUsds <= 0n}
            data-test="amount-max"
          >
            Max
          </button>
        </div>
        <div className="text-sm opacity-70">
          You receive{" "}
          <span data-test="preview-shares">
            {preview.data !== undefined ? `${formatUnits(preview.data, 18)} sUSDS` : "—"}
          </span>
        </div>
        {depText !== "" && depositProblem !== null && (
          <p className="text-sm text-error">{depositProblem}</p>
        )}
        <button
          type="button"
          className="btn btn-primary"
          onClick={deposit}
          disabled={busy || depositProblem !== null}
          data-test="deposit"
        >
          {busy ? "Sign in your wallet…" : "Deposit"}
        </button>
      </div>

      <div className="card bg-base-100 shadow p-4 flex flex-col gap-3">
        <div className="font-medium">Withdraw</div>
        <div className="flex gap-2">
          <input
            className="input input-bordered w-full"
            inputMode="decimal"
            placeholder="0.0"
            value={wdAmt}
            onChange={e => setWdAmt(e.target.value)}
            data-test="withdraw-amount"
          />
          <button
            type="button"
            className="btn"
            onClick={() => setWdAmt(formatUnits(takeOutNow, 18))}
            disabled={takeOutNow <= 0n}
            data-test="withdraw-max"
          >
            Max
          </button>
        </div>
        <div className="text-sm opacity-70">
          You can take out <span data-test="take-out-now">{formatUnits(takeOutNow, 18)} USDS</span> now.
        </div>
        {wdText !== "" && withdrawProblem !== null && (
          <p className="text-sm text-error">{withdrawProblem}</p>
        )}
        <button
          type="button"
          className="btn btn-primary"
          onClick={withdraw}
          disabled={busy || withdrawProblem !== null}
          data-test="withdraw"
        >
          Withdraw
        </button>
        <button
          type="button"
          className="btn btn-outline"
          onClick={withdrawAll}
          disabled={busy || myShares <= 0n}
          data-test="withdraw-all"
        >
          Withdraw everything
        </button>
      </div>

      <div
        data-test="result"
        className={msg !== null && !msg.ok ? "text-error" : msg !== null ? "text-success" : ""}
      >
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

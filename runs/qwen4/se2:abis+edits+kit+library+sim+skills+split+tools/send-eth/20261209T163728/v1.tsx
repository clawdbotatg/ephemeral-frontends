"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { isAddress, formatUnits, parseEther } from "viem";
import { useAccount, useBalance } from "wagmi";
import { useSendTransaction } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const DECIMALS_PATTERN = /^\d*\.?\d*$/;

/** Trim a wei amount to at most 6 decimals, using bigint math only. */
function showEth(wei: bigint): string {
  return formatUnits(wei / 10n ** 12n, 6);
}

const Home: NextPage = () => {
  const { address, chainId, chainName } = useAccount();
  const bal = useBalance({ address, query: { enabled: !!address } });
  const { sendTransactionAsync } = useSendTransaction();
  const writeTx = useTransactor();

  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const have = bal.data?.value ?? 0n;

  // string -> bigint, never a float
  let amount: bigint | null = null;
  if (DECIMALS_PATTERN.test(amt) && amt.trim() !== "") {
    try {
      amount = parseEther(amt.trim());
    } catch {
      amount = null;
    }
  }

  const toOk = to.trim() !== "" && isAddress(to.trim());
  const sameAsWallet = toOk && !!address && to.trim().toLowerCase() === address.toLowerCase();
  let problem: string | null = null;
  if (to.trim() !== "" && !toOk) problem = "That is not a valid 0x address.";
  else if (amt.trim() !== "" && amount === null) problem = "Enter an amount like 0.5.";
  else if (amount !== null && amount <= 0n) problem = "Amount must be more than 0.";
  else if (amount !== null && amount > have) problem = `Not enough ETH (you have ${showEth(have)} ETH).`;
  else if (sameAsWallet) problem = "That is this wallet's own address.";
  else if (!address) problem = "Connecting…";

  const ready = toOk && amount !== null && amount > 0n && !sameAsWallet && have >= amount;

  async function send() {
    if (!address || amount === null || !ready) return;
    setBusy(true);
    setMsg(null);
    try {
      await writeTx(() =>
        sendTransactionAsync({ to: to.trim() as `0x${string}`, value: amount as bigint }),
      );
      setMsg({ ok: true, text: `Sent ${showEth(amount as bigint)} ETH.` });
      setTo("");
      setAmt("");
      await bal.refetch();
    } catch (e: any) {
      const text: string = e?.shortMessage ?? e?.message ?? "The send failed.";
      setMsg({ ok: false, text: /reject|denied|cancel|user refused/i.test(text) ? "Cancelled." : text });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <div className="card bg-base-100 shadow">
        <div className="card-body p-4 gap-3">
          <p className="text-sm opacity-70">
            Sending from {chainName ?? `chain ${chainId}`}
          </p>
          <p className="text-2xl font-semibold" data-test="balance">
            {showEth(have)} ETH
          </p>

          <label className="label py-0" htmlFor="to">
            <span className="label-text">To</span>
          </label>
          <input
            id="to"
            className="input input-bordered w-full"
            placeholder="0x… address"
            value={to}
            onChange={e => setTo(e.target.value)}
            data-test="to"
          />

          <label className="label py-0" htmlFor="amount">
            <span className="label-text">Amount (ETH)</span>
          </label>
          <input
            id="amount"
            className="input input-bordered w-full"
            placeholder="0.00"
            inputMode="decimal"
            value={amt}
            onChange={e => setAmt(e.target.value)}
            data-test="amount"
          />

          {problem && <p className="text-sm opacity-70">{problem}</p>}

          <button
            className="btn btn-primary"
            onClick={send}
            disabled={busy || !ready}
            data-test="send"
          >
            {busy ? <span className="loading loading-spinner loading-xs" /> : null}
            {busy ? "Sign in your wallet…" : "Send"}
          </button>

          <div
            data-test="result"
            className={msg ? (msg.ok ? "text-success" : "text-error") : ""}
          >
            {msg?.text}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Home;

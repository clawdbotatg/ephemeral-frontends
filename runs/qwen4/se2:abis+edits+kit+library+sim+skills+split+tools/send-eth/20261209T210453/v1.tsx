"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, formatEther, isAddress, parseEther } from "viem";
import { useAccount, useBalance, useSendTransaction } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const AMOUNT_RE = /^\d*\.?\d*$/;

const Home: NextPage = () => {
  const { address, chainName } = useAccount();
  const { data: bal, refetch: refetchBalance } = useBalance({ address });
  const { sendTransactionAsync } = useSendTransaction();
  const writeTx = useTransactor();

  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const trimmed = to.trim();
  const validTo = trimmed.length > 0 && isAddress(trimmed, { strict: false });

  let amount: bigint | null = null;
  if (AMOUNT_RE.test(amt.trim()) && amt.trim() !== "" && !amt.trim().startsWith(".")) {
    try {
      amount = parseEther(amt.trim());
    } catch {
      amount = null;
    }
  }

  const have = bal?.data?.value ?? 0n;
  const tooBig = amount !== null && amount > have;
  const notNumber = amt.trim() !== "" && amount === null;

  let problem: string | null = null;
  if (trimmed && !validTo) problem = "That is not a valid address.";
  else if (notNumber) problem = "Amount must be a number, like 0.5.";
  else if (amt.trim() === "" || amount === null) problem = "Enter an amount.";
  else if (amount <= 0n) problem = "Amount must be more than 0.";
  else if (tooBig) problem = "Not enough ETH — that is more than your balance.";

  const canSend = !!address && validTo && amount !== null && amount > 0n && !tooBig && !busy;

  async function send() {
    if (!address || !validTo || amount === null) return;
    setBusy(true);
    setMsg(null);
    try {
      await writeTx(() => sendTransactionAsync({ to: trimmed as Address, value: amount as bigint }));
      setMsg({ ok: true, text: `Sent ${amt.trim()} ETH to ${trimmed}.` });
      setAmt("");
      await refetchBalance();
    } catch (e: any) {
      const text: string = e?.shortMessage ?? e?.message ?? "";
      setMsg({
        ok: false,
        text: /reject|denied|cancel|user denied/i.test(text) ? "You cancelled the send." : text || "The send failed.",
      });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <div className="card bg-base-100 shadow">
        <div className="card-body">
          <p className="text-sm opacity-70">
            Balance on {chainName ?? "this network"}
          </p>
          <b data-test="balance" className="text-3xl">
            {formatEther(have)} ETH
          </b>
        </div>
      </div>

      <label className="form-control w-full">
        <span className="label-text">To</span>
        <input
          className="input input-bordered w-full font-mono"
          placeholder="0x…"
          value={trimmed}
          onChange={e => setTo(e.target.value)}
          data-test="to"
          spellCheck={false}
          autoCapitalize="off"
        />
      </label>

      <label className="form-control w-full">
        <span className="label-text">Amount (ETH)</span>
        <input
          className="input input-bordered w-full"
          placeholder="0.0"
          inputMode="decimal"
          value={amt}
          onChange={e => setAmt(e.target.value)}
          data-test="amount"
        />
      </label>

      {(trimmed || amt) && problem && (
        <p className="alert alert-error py-2 text-sm" data-test="problem">
          {problem}
        </p>
      )}

      <button className="btn btn-primary" onClick={send} disabled={!canSend} data-test="send">
        {busy ? (
          <>
            <span className="loading loading-spinner loading-sm" />
            Signing…
          </>
        ) : (
          "Send"
        )}
      </button>

      <div data-test="result" className={msg ? (msg.ok ? "alert alert-success py-2 text-sm" : "alert alert-error py-2 text-sm") : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

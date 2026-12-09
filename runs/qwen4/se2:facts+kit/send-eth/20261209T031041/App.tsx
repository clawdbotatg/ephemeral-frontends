"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { formatEther, isAddress, parseEther } from "viem";
import { useAccount, useBalance, useEstimateFeesPerGas, useSendTransaction } from "wagmi";
import { Address } from "@scaffold-ui/components";
import { useTransactor } from "~~/hooks/scaffold-eth";
import { notification } from "~~/utils/scaffold-eth";

const GAS_UNITS = 21000n; // plain value transfer
const FALLBACK_GAS_PRICE = 2_000_000_000n; // 2 gwei

const Home: NextPage = () => {
  const { address, chainId, chain } = useAccount();
  const bal = useBalance({ address, query: { enabled: !!address } });
  const { data: fees } = useEstimateFeesPerGas({ chainId });
  const { sendTransactionAsync } = useSendTransaction();
  const writeTx = useTransactor();

  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const have = bal.data?.value ?? 0n;

  // amount typed as a string ("1.5") -> bigint wei. No floats, ever.
  const amtText = amt.trim();
  const shaped = /^\d+(?:\.\d+)?$/.test(amtText);
  let parsed: bigint | null = null;
  if (shaped) {
    try {
      parsed = parseEther(amtText);
    } catch {
      parsed = null;
    }
  }
  const amount: bigint = parsed ?? 0n;

  const gasCost = GAS_UNITS * ((fees?.maxFeePerGas ?? fees?.gasPrice ?? FALLBACK_GAS_PRICE) as bigint);

  let problem: string | null = null;
  if (!isAddress(to.trim())) problem = "Enter a valid address (0x…).";
  else if (amtText === "") problem = "Enter an amount.";
  else if (!shaped) problem = "Numbers only, like 1.5.";
  else if (parsed === null) problem = "That amount is not valid.";
  else if (amount === 0n) problem = "Enter an amount above 0.";
  else if (amount > have) problem = "Not enough ETH.";
  else if (amount + gasCost > have) problem = "Leave a little ETH for the network fee.";

  async function send() {
    if (!address || problem || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      await writeTx(() =>
        sendTransactionAsync({ to: to.trim() as `0x${string}`, value: amount }),
      );
      const text = `Sent ${formatEther(amount)} ETH.`;
      setMsg({ ok: true, text });
      notification.success(text);
      setAmt("");
      await bal.refetch(); // refresh every number on the page
    } catch (e: any) {
      const raw = e?.shortMessage ?? e?.message ?? "The send failed.";
      const text = /reject|denied|cancel|user denied/i.test(raw) ? "Cancelled in the wallet." : raw;
      setMsg({ ok: false, text });
      notification.error(text);
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <div className="text-sm opacity-70">
        Sending from <Address address={address} /> on {chain?.name ?? `chain ${chainId}`}
      </div>

      <div className="stats stats-horizontal shadow bg-base-100 w-full">
        <div className="stat">
          <div className="stat-title">Balance</div>
          <div className="stat-value text-2xl">
            <b data-test="balance">{formatEther(have)} ETH</b>
          </div>
        </div>
      </div>

      <label className="form-control w-full">
        <span className="label-text">To</span>
        <input
          className="input input-bordered w-full"
          placeholder="0x… address"
          spellCheck={false}
          autoCapitalize="off"
          value={to}
          onChange={e => setTo(e.target.value)}
          data-test="to"
        />
      </label>

      <label className="form-control w-full">
        <span className="label-text">Amount (ETH)</span>
        <input
          className="input input-bordered w-full"
          placeholder="0.0"
          inputMode="decimal"
          spellCheck={false}
          value={amt}
          onChange={e => setAmt(e.target.value)}
          data-test="amount"
        />
      </label>

      {(to !== "" || amt !== "") && problem && <p className="text-sm text-error">{problem}</p>}

      <button
        className="btn btn-primary w-full"
        onClick={send}
        disabled={busy || !!problem || bal.isLoading}
        data-test="send"
      >
        {busy ? (
          <>
            <span className="loading loading-spinner loading-sm" /> Signing in your wallet…
          </>
        ) : (
          "Send"
        )}
      </button>

      <div
        data-test="result"
        className={`text-sm ${msg ? (msg.ok ? "text-success" : "text-error") : ""}`}
      >
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

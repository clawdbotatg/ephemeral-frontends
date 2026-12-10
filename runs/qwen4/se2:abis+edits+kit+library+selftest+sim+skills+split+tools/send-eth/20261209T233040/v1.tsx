"use client";

import { useState } from "react";
import { isAddress, formatEther, parseEther, getAddress } from "viem";
import { useAccount, useBalance, usePublicClient, useSendTransaction } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { useTransactor } from "~~/hooks/scaffold-eth";

// A plain ETH send is a value transfer: no contract, no approval.
// 500k gas is a generous ceiling for a Safe execution; we then take 2x the fee cap.
const GAS_CEILING = 500000n;

const Home = () => {
  const { address, chainId } = useAccount();
  const client = usePublicClient();
  const { sendTransactionAsync } = useSendTransaction();
  const writeTx = useTransactor();

  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const bal = useBalance({
    address,
    chainId,
    query: { enabled: !!address && !!chainId },
  });

  const gasPrice = useQuery({
    queryKey: ["gas-price", chainId],
    enabled: !!client && !!chainId,
    queryFn: async () => await client!.getGasPrice(),
  });

  const have = bal.data?.value ?? 0n;
  // Fee the wallet must still pay on top of the amount. If the read failed we
  // fall back to 0 so the button is not stuck; the amount check below still applies.
  const gasBuffer = gasPrice.data ? (GAS_CEILING * gasPrice.data * 2n) / 1n : 0n;

  let amount: bigint | null = null;
  let parseError = false;
  if (amt.trim() !== "") {
    try {
      amount = parseEther(amt.trim());
    } catch {
      parseError = true;
    }
  }

  let problem: string | null = null;
  if (!isAddress(to, { strict: false })) problem = "Enter a valid address.";
  else if (parseError) problem = "Enter a valid amount.";
  else if (amount === null || amount <= 0n) problem = "Enter an amount.";
  else if (amount + gasBuffer > have)
    problem = gasBuffer > 0n ? "Not enough ETH for this amount plus gas." : "Not enough ETH.";

  async function send() {
    if (!address || problem || amount === null || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const dest = getAddress(to, { strict: false });
      await writeTx(() => sendTransactionAsync({ to: dest, value: amount as bigint }));
      setMsg({ ok: true, text: `Sent ${formatEther(amount as bigint)} ETH to ${dest}.` });
      setAmt("");
      setTo("");
    } catch (e: any) {
      const m: string = e?.message ?? e?.shortMessage ?? "";
      setMsg({
        ok: false,
        text: /reject|denied|cancel|user refused|User rejected/i.test(m)
          ? "Cancelled in the wallet."
          : e?.shortMessage ?? "The send failed.",
      });
    } finally {
      setBusy(false);
      await bal.refetch();
      await gasPrice.refetch();
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <div className="card bg-base-100 shadow">
        <div className="card-body p-4 gap-2">
          <div className="text-sm opacity-70">Wallet balance</div>
          <b className="text-2xl" data-test="balance">
            {formatEther(have)} ETH
          </b>
          {gasPrice.isError && <div className="text-xs opacity-60">Gas price unavailable — send only what you can spare.</div>}
        </div>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-sm opacity-70">To</span>
        <input
          className="input input-bordered w-full"
          placeholder="0x…"
          value={to}
          onChange={e => setTo(e.target.value)}
          data-test="to"
        />
      </label>

      <label className="flex flex-col gap-1">
        <span className="text-sm opacity-70">Amount (ETH)</span>
        <input
          className="input input-bordered w-full"
          placeholder="0.0"
          inputMode="decimal"
          value={amt}
          onChange={e => setAmt(e.target.value)}
          data-test="amount"
        />
      </label>

      {(to.trim() !== "" || amt.trim() !== "") && problem && <p className="text-sm text-error">{problem}</p>}

      <button className="btn btn-primary" onClick={send} disabled={busy || !!problem} data-test="send">
        {busy ? (
          <>
            <span className="loading loading-spinner loading-sm" /> Signing…
          </>
        ) : (
          "Send"
        )}
      </button>

      <div
        data-test="result"
        className={msg ? (msg.ok ? "alert alert-success text-sm" : "alert alert-error text-sm") : ""}
      >
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

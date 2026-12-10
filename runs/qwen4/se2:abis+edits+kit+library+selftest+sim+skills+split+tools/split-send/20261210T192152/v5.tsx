"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, encodeFunctionData, erc20Abi, formatUnits, isAddress, parseUnits } from "viem";
import { useAccount, useReadContract } from "wagmi";
import { notification } from "~~/utils/scaffold-eth";
import { sendBatch } from "~~/utils/safeBatch";

/** USDC on Base, 6 decimals — read from the contract itself (symbol/decimals checked on chain). */
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const DECIMALS = 6;
const AMOUNT_RE = /^\d*(\.\d*)?$/;

type Row = { to: string; amount: string };
const blankRow = (): Row => ({ to: "", amount: "" });

const Home: NextPage = () => {
  const { address, chainId } = useAccount();

  const balance = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });

  const [rows, setRows] = useState<Row[]>([blankRow()]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const have = balance.data ?? 0n;

  const update = (i: number, field: keyof Row, value: string) =>
    setRows(prev => prev.map((r, j) => (j === i ? { ...r, [field]: value } : r)));

  const remove = (i: number) => setRows(prev => (prev.length > 1 ? prev.filter((_, j) => j !== i) : prev));

  const addRow = () => setRows(prev => [...prev, blankRow()]);

  // Parse every row without ever touching a float.
  const parsed = rows.map(row => {
    const to = row.to.trim();
    const raw = row.amount.trim();
    const empty = to === "" && raw === "";

    let amount = 0n;
    let error: string | null = null;

    if (raw === "") error = "Enter an amount.";
    else if (!AMOUNT_RE.test(raw) || raw === "." || raw.endsWith(".")) error = "Enter a valid amount.";
    else {
      try {
        const value = parseUnits(raw, DECIMALS);
        if (value <= 0n) error = "Amount must be more than 0.";
        else amount = value;
      } catch {
        error = "Enter a valid amount.";
      }
    }

    const toError = to === "" ? "Enter an address." : !isAddress(to) ? "That is not a valid address." : null;

    return { to, amount, empty, error: error ?? toError };
  });

  const filled = parsed.filter(p => !p.empty);
  const total = filled.reduce((sum, p) => sum + p.amount, 0n);
  const after = have > total ? have - total : 0n;

  const firstError = filled.find(p => p.error)?.error ?? null;
  const tooMuch = total > have ? "Not enough USDC in this wallet." : null;
  const nothing = filled.length === 0 ? "Add a recipient and an amount." : null;
  const problem = firstError ?? tooMuch ?? nothing;

  async function sendAll() {
    if (problem || busy || !address) return;
    setBusy(true);
    setMsg(null);
    try {
      // One user action, one request to the wallet: every transfer in a single batch.
      const calls = filled.map(p => ({
        to: USDC,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: "transfer",
          args: [p.to as Address, p.amount],
        }),
      }));

      await sendBatch(calls);

      setMsg({
        ok: true,
        text: `Sent ${calls.length} payment${calls.length === 1 ? "" : "s"} (${formatUnits(total, DECIMALS)} USDC).`,
      });
      notification.success("Payments sent.");
      setRows([blankRow()]);
      await balance.refetch();
    } catch (e: any) {
      const raw: string = e?.shortMessage ?? e?.message ?? "It failed.";
      const text = /reject|denied|cancel|user denied/i.test(raw) ? "Cancelled — nothing was sent." : raw;
      setMsg({ ok: false, text });
      notification.error(text);
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">This app works on Base.</p>;

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4 p-4">
      <div className="card bg-base-100 shadow">
        <div className="card-body p-4">
          <h1 className="text-lg font-semibold">Pay several people in USDC</h1>
          <p className="text-sm opacity-70">
            Every row is sent in one batch, signed once in your wallet. USDC on Base, 6 decimals.
          </p>
          <div className="stats stats-vertical sm:stats-horizontal mt-2 w-full">
            <div className="stat p-3">
              <div className="stat-title text-xs">Wallet balance</div>
              <div className="stat-value text-xl">
                <b data-test="wallet-balance">{formatUnits(have, DECIMALS)} USDC</b>
              </div>
            </div>
            <div className="stat p-3">
              <div className="stat-title text-xs">Total to send</div>
              <div className="stat-value text-xl">
                <b data-test="total">{formatUnits(total, DECIMALS)} USDC</b>
              </div>
            </div>
            <div className="stat p-3">
              <div className="stat-title text-xs">Left after</div>
              <div className="stat-value text-xl">
                <b data-test="after">{formatUnits(after, DECIMALS)} USDC</b>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        {rows.map((row, i) => {
          const p = parsed[i];
          return (
            <div key={i} className="card bg-base-100 shadow">
              <div className="card-body flex-row items-start gap-2 p-3">
                <div className="flex flex-1 flex-col gap-2">
                  {i === 0 ? (
                    <input
                      className="input input-bordered w-full"
                      data-test="to-0"
                      placeholder="0x… recipient"
                      autoComplete="off"
                      spellCheck={false}
                      value={row.to}
                      onChange={e => update(0, "to", e.target.value)}
                    />
                  ) : i === 1 ? (
                    <input
                      className="input input-bordered w-full"
                      data-test="to-1"
                      placeholder="0x… recipient"
                      autoComplete="off"
                      spellCheck={false}
                      value={row.to}
                      onChange={e => update(1, "to", e.target.value)}
                    />
                  ) : (
                    <input
                      className="input input-bordered w-full"
                      data-test={`to-${i}`}
                      placeholder="0x… recipient"
                      autoComplete="off"
                      spellCheck={false}
                      value={row.to}
                      onChange={e => update(i, "to", e.target.value)}
                    />
                  )}
                  <div className="flex items-center gap-2">
                    {i === 0 ? (
                      <input
                        className="input input-bordered w-full"
                        data-test="amount-0"
                        placeholder="0.00"
                        inputMode="decimal"
                        autoComplete="off"
                        value={row.amount}
                        onChange={e => update(0, "amount", e.target.value)}
                      />
                    ) : i === 1 ? (
                      <input
                        className="input input-bordered w-full"
                        data-test="amount-1"
                        placeholder="0.00"
                        inputMode="decimal"
                        autoComplete="off"
                        value={row.amount}
                        onChange={e => update(1, "amount", e.target.value)}
                      />
                    ) : (
                      <input
                        className="input input-bordered w-full"
                        data-test={`amount-${i}`}
                        placeholder="0.00"
                        inputMode="decimal"
                        autoComplete="off"
                        value={row.amount}
                        onChange={e => update(i, "amount", e.target.value)}
                      />
                    )}
                    <span className="text-sm opacity-70">USDC</span>
                  </div>
                  {!p.empty && p.error && <p className="text-sm text-error">{p.error}</p>}
                </div>
                {rows.length > 1 && (
                  <button
                    className="btn btn-ghost btn-sm"
                    aria-label={`Remove row ${i + 1}`}
                    disabled={busy}
                    onClick={() => remove(i)}
                  >
                    ×
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <button className="btn btn-outline" onClick={addRow} disabled={busy} data-test="add">
        + Add another payment
      </button>

      <button className="btn btn-primary" onClick={sendAll} disabled={busy || !!problem} data-test="send">
        {busy ? (
          <>
            <span className="loading loading-spinner loading-sm" /> Signing in your wallet…
          </>
        ) : (
          <>
            Send {filled.length > 0 ? `${filled.length} payment${filled.length === 1 ? "" : "s"}` : "payments"}
          </>
        )}
      </button>

      {problem && (rows.length > 1 || rows[0].to !== "" || rows[0].amount !== "") && !busy && (
        <p className="text-sm opacity-70">{problem}</p>
      )}

      <div
        data-test="result"
        role="status"
        className={msg ? (msg.ok ? "alert alert-success text-sm" : "alert alert-error text-sm") : ""}
      >
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

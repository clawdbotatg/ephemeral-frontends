"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, formatEther, parseAbi, parseEther } from "viem";
import { useAccount, useBalance, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const WETH: Address = "0x4200000000000000000000000000000000000006"; // Base, 18 decimals

const wethAbi = parseAbi([
  "function deposit() payable",
  "function withdraw(uint256 wad)",
  "function balanceOf(address) view returns (uint256)",
]);

const AMOUNT_RE = /^\d+(\.\d{1,18})?$/;

function fmt(wei: bigint) {
  return formatEther(wei);
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const ethBal = useBalance({ address, query: { enabled: !!address } });
  const wethBal = useReadContract({
    address: WETH,
    abi: wethAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState<"wrap" | "unwrap" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const eth = ethBal.data?.value ?? 0n;
  const weth = wethBal.data ?? 0n;

  const shape = !AMOUNT_RE.test(amt)
    ? amt.length === 0
      ? null
      : "Enter an amount like 1.5 (up to 18 decimals)."
    : null;

  let amount: bigint | null = null;
  if (shape === null && amt.length > 0) {
    try {
      amount = parseEther(amt);
    } catch {
      amount = null;
    }
  }

  const bad =
    amount === null || amount <= 0n
      ? "Enter an amount greater than 0."
      : shape ?? null;

  const wrapProblem = bad ?? (amount! > eth ? "Not enough ETH." : null);
  const unwrapProblem = bad ?? (amount! > weth ? "Not enough WETH." : null);

  function fail(e: unknown) {
    const m = (e as any)?.shortMessage ?? (e as any)?.message ?? "";
    setMsg({
      ok: false,
      text: /reject|denied|cancel|user denied/i.test(m) ? "Cancelled in the wallet." : (m || "The transaction failed."),
    });
  }

  async function refresh() {
    await Promise.all([ethBal.refetch(), wethBal.refetch()]);
  }

  async function wrap() {
    if (wrapProblem || !address) return;
    setBusy("wrap");
    setMsg(null);
    try {
      await writeTx(() =>
        writeContractAsync({
          address: WETH,
          abi: wethAbi,
          functionName: "deposit",
          args: [],
          value: amount!,
        }),
      );
      setMsg({ ok: true, text: `Wrapped ${amt} ETH into WETH.` });
      setAmt("");
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  async function unwrap() {
    if (unwrapProblem || !address) return;
    setBusy("unwrap");
    setMsg(null);
    try {
      await writeTx(() =>
        writeContractAsync({
          address: WETH,
          abi: wethAbi,
          functionName: "withdraw",
          args: [amount!.toString()],
        }),
      );
      setMsg({ ok: true, text: `Unwrapped ${amt} WETH back to ETH.` });
      setAmt("");
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">This app works on Base.</p>;

  const loading = ethBal.isLoading || wethBal.isLoading;
  const hint = shape ?? (bad ? null : wrapProblem ?? unwrapProblem);

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Wrap and unwrap ETH</h1>

      <div className="stats stats-vertical bg-base-100 shadow">
        <div className="stat">
          <div className="stat-title">ETH balance</div>
          <div className="stat-value text-2xl" data-test="eth-balance">
            {loading ? "…" : `${fmt(eth)} ETH`}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">WETH balance</div>
          <div className="stat-value text-2xl" data-test="weth-balance">
            {loading ? "…" : `${fmt(weth)} WETH`}
          </div>
        </div>
      </div>

      <label className="label" htmlFor="amount">
        Amount
      </label>
      <input
        id="amount"
        className="input input-bordered w-full"
        inputMode="decimal"
        placeholder="1.5"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        data-test="amount"
      />

      {hint && <p className="text-sm opacity-70">{hint}</p>}

      <div className="flex gap-2">
        <button className="btn btn-primary flex-1" onClick={wrap} disabled={busy !== null || !!wrapProblem} data-test="wrap">
          {busy === "wrap" ? (
            <>
              <span className="loading loading-spinner loading-sm" /> Sign in wallet…
            </>
          ) : (
            "Wrap"
          )}
        </button>
        <button className="btn btn-secondary flex-1" onClick={unwrap} disabled={busy !== null || !!unwrapProblem} data-test="unwrap">
          {busy === "unwrap" ? (
            <>
              <span className="loading loading-spinner loading-sm" /> Sign in wallet…
            </>
          ) : (
            "Unwrap"
          )}
        </button>
      </div>

      <div
        role="status"
        className={msg ? (msg.ok ? "text-success" : "text-error") : ""}
        data-test="result"
      >
        {msg?.text}
      </div>

      <p className="text-xs opacity-60">
        Wrap sends ETH to WETH9 ({WETH}) with <code>deposit()</code>. Unwrap calls <code>withdraw()</code>. No approval
        needed.
      </p>
    </div>
  );
};

export default Home;

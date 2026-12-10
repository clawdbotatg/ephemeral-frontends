"use client";

import { useMemo, useState } from "react";
import type { NextPage } from "next";
import { type Address, formatEther, parseUnits } from "viem";
import { useAccount, useBalance, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const WETH: Address = "0x4200000000000000000000000000000000000006"; // Base, 18 decimals

// Keep a little ETH aside so the wallet can still pay for gas.
const GAS_RESERVE = 1000000000000000n; // 0.001 ETH

const wethAbi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "deposit",
    stateMutability: "payable",
    inputs: [],
    outputs: [],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [{ name: "wad", type: "uint256" }],
    outputs: [],
  },
] as const;

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const onBase = chainId === 8453;

  const eth = useBalance({ address, query: { enabled: !!address } });
  const weth = useReadContract({
    address: WETH,
    abi: wethAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && onBase },
  });

  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState<null | "wrap" | "unwrap">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const ethBalance = eth.data?.value ?? 0n;
  const wethBalance = weth.data ?? 0n;

  // String → bigint. parseUnits throws on garbage; no float ever touches it.
  const parsed = useMemo(() => {
    const raw = amt.trim();
    if (raw === "") return null;
    if (!/^\d*\.?\d*$/.test(raw) || raw === "." || raw === "") return null;
    try {
      const value = parseUnits(raw, 18);
      return value;
    } catch {
      return null;
    }
  }, [amt]);

  const wrapProblem =
    parsed === null
      ? amt.trim() !== ""
        ? "Enter a number (up to 18 decimals)."
        : null
      : parsed <= 0n
        ? "Enter an amount."
        : parsed + GAS_RESERVE > ethBalance
          ? "Not enough ETH (keep 0.001 for gas)."
          : null;

  const unwrapProblem =
    parsed === null
      ? amt.trim() !== ""
        ? "Enter a number (up to 18 decimals)."
        : null
      : parsed <= 0n
        ? "Enter an amount."
        : parsed > wethBalance
          ? "Not enough WETH."
          : null;

  function textOfError(e: any) {
    const m = e?.shortMessage ?? e?.message ?? "";
    return /reject|denied|cancel|user aborted/i.test(m) ? "Cancelled in wallet." : (e?.shortMessage ?? "The transaction failed.");
  }

  async function run(kind: "wrap" | "unwrap") {
    if (busy) return;
    setBusy(kind);
    setMsg(null);
    try {
      if (kind === "wrap") {
        await writeTx(() =>
          writeContractAsync({ address: WETH, abi: wethAbi, functionName: "deposit", args: [], value: parsed as bigint }),
        );
        setMsg({ ok: true, text: `Wrapped ${formatEther(parsed as bigint)} ETH into WETH.` });
      } else {
        await writeTx(() =>
          writeContractAsync({ address: WETH, abi: wethAbi, functionName: "withdraw", args: [parsed as bigint] }),
        );
        setMsg({ ok: true, text: `Unwrapped ${formatEther(parsed as bigint)} WETH back to ETH.` });
      }
      setAmt("");
    } catch (e: any) {
      setMsg({ ok: false, text: textOfError(e) });
    } finally {
      setBusy(null);
      await Promise.all([eth.refetch(), weth.refetch()]);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onBase) return <p className="p-4">This app works on Base.</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <div className="card bg-base-100 shadow">
        <div className="card-body">
          <h2 className="card-title text-base">WETH on Base</h2>
          <div className="stats stats-vertical w-full">
            <div className="stat">
              <div className="stat-title">ETH balance</div>
              <div className="stat-value text-2xl" data-test="eth-balance">
                {formatEther(ethBalance)} ETH
              </div>
            </div>
            <div className="stat">
              <div className="stat-title">WETH balance</div>
              <div className="stat-value text-2xl" data-test="weth-balance">
                {formatEther(wethBalance)} WETH
              </div>
            </div>
          </div>
        </div>
      </div>

      <label className="form-control w-full">
        <span className="label-text">Amount (ETH)</span>
        <input
          className="input input-bordered w-full"
          placeholder="0.00"
          inputMode="decimal"
          value={amt}
          onChange={e => setAmt(e.target.value)}
          disabled={busy !== null}
          data-test="amount"
        />
      </label>

      <div className="flex gap-2">
        <button
          className="btn btn-primary flex-1"
          onClick={() => run("wrap")}
          disabled={busy !== null || !!wrapProblem}
          data-test="wrap"
        >
          {busy === "wrap" ? "Sign in your wallet…" : "Wrap ETH"}
        </button>
        <button
          className="btn btn-secondary flex-1"
          onClick={() => run("unwrap")}
          disabled={busy !== null || !!unwrapProblem}
          data-test="unwrap"
        >
          {busy === "unwrap" ? "Sign in your wallet…" : "Unwrap WETH"}
        </button>
      </div>

      {(wrapProblem || unwrapProblem) && amt.trim() !== "" && (
        <p className="text-sm opacity-70">{wrapProblem ?? unwrapProblem}</p>
      )}

      <div data-test="result" className={msg && !msg.ok ? "text-error text-sm" : "text-success text-sm"}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, erc20Abi, formatEther, parseEther } from "viem";
import { useAccount, useBalance, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";
import { notification } from "~~/utils/scaffold-eth";

// Canonical WETH9 on Base (8453), 18 decimals.
const WETH: Address = "0x4200000000000000000000000000000000000006";

// WETH9 on Base: deposit() is payable (the amount is the call value), withdraw(wad).
// viem's erc20Abi does not carry these, so spell them out.
const wethAbi = [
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
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

// ETH left over for gas so a wrap never fails for "not enough ETH".
const GAS_RESERVE = parseEther("0.001");

const Home: NextPage = () => {
  const { address, chainId } = useAccount();

  const eth = useBalance({ address, query: { enabled: !!address } });
  const weth = useReadContract({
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

  // Whole coins typed by the user -> wei, never through a float.
  let amount: bigint | undefined;
  if (amt.trim() !== "") {
    try {
      const parsed = parseEther(amt.trim());
      amount = parsed > 0n ? parsed : undefined;
    } catch {
      amount = undefined;
    }
  }

  const ethBalance = eth.data?.value ?? 0n;
  const wethBalance = weth.data ?? 0n;

  const badInput =
    amt.trim() !== "" && amount === undefined ? "Enter a number like 1.5." : null;

  const wrapProblem =
    badInput ??
    (amount === undefined
      ? "Enter an amount."
      : amount > ethBalance
        ? "Not enough ETH."
        : amount + GAS_RESERVE > ethBalance
          ? `Keep about 0.001 ETH for gas.`
          : null);

  const unwrapProblem =
    badInput ??
    (amount === undefined
      ? "Enter an amount."
      : amount > wethBalance
        ? "Not enough WETH."
        : null);

  async function refresh() {
    await Promise.all([eth.refetch(), weth.refetch()]);
  }

  function describe(e: unknown): string {
    const m = (e as any)?.shortMessage ?? (e as any)?.message ?? "";
    if (/reject|denied|cancel|user rejected/i.test(m)) return "Cancelled in the wallet.";
    if (/insufficient funds/i.test(m)) return "Not enough ETH to cover that plus gas.";
    return "The wallet refused it.";
  }

  async function wrap() {
    if (wrapProblem || amount === undefined) return;
    setBusy("wrap");
    setMsg(null);
    try {
      // deposit() is payable: the amount is the call's value. One signature.
      await writeTx(() =>
        writeContractAsync({ address: WETH, abi: wethAbi, functionName: "deposit", value: amount }),
      );
      setMsg({ ok: true, text: `Wrapped ${formatEther(amount)} ETH into WETH.` });
      notification.success("Wrapped.");
      setAmt("");
    } catch (e) {
      const text = describe(e);
      setMsg({ ok: false, text });
      notification.error(text);
    } finally {
      await refresh();
      setBusy(null);
    }
  }

  async function unwrap() {
    if (unwrapProblem || amount === undefined) return;
    setBusy("unwrap");
    setMsg(null);
    try {
      await writeTx(() =>
        writeContractAsync({ address: WETH, abi: wethAbi, functionName: "withdraw", args: [amount] }),
      );
      setMsg({ ok: true, text: `Unwrapped ${formatEther(amount)} WETH back to ETH.` });
      notification.success("Unwrapped.");
      setAmt("");
    } catch (e) {
      const text = describe(e);
      setMsg({ ok: false, text });
      notification.error(text);
    } finally {
      await refresh();
      setBusy(null);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">This app works on Base.</p>;

  const hint = busy === "wrap" ? wrapProblem : busy === "unwrap" ? unwrapProblem : badInput;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <h1 className="text-2xl font-bold">Wrap ETH</h1>

      <div className="stats stats-horizontal bg-base-100 shadow">
        <div className="stat">
          <div className="stat-title">ETH</div>
          <div className="stat-value text-lg" data-test="eth-balance">
            {eth.isLoading ? "…" : `${formatEther(ethBalance)} ETH`}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">WETH</div>
          <div className="stat-value text-lg" data-test="weth-balance">
            {weth.isLoading ? "…" : `${formatEther(wethBalance)} WETH`}
          </div>
        </div>
      </div>

      <label className="form-control w-full">
        <span className="label-text mb-1">Amount (ETH)</span>
        <input
          className="input input-bordered w-full"
          placeholder="1.5"
          inputMode="decimal"
          value={amt}
          onChange={e => setAmt(e.target.value)}
          data-test="amount"
        />
      </label>

      {hint && (amt.trim() !== "" || busy) && <p className="text-sm opacity-70">{hint}</p>}

      <button
        className="btn btn-primary"
        onClick={wrap}
        disabled={busy !== null || wrapProblem !== null}
        data-test="wrap"
      >
        {busy === "wrap" ? (
          <>
            <span className="loading loading-spinner loading-sm" /> Sign in your wallet…
          </>
        ) : (
          "Wrap"
        )}
      </button>

      <button
        className="btn btn-secondary"
        onClick={unwrap}
        disabled={busy !== null || unwrapProblem !== null}
        data-test="unwrap"
      >
        {busy === "unwrap" ? (
          <>
            <span className="loading loading-spinner loading-sm" /> Sign in your wallet…
          </>
        ) : (
          "Unwrap"
        )}
      </button>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

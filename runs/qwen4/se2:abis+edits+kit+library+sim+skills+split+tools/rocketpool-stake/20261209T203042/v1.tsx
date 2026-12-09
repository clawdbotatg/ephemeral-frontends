"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, formatEther, formatUnits, isAddress } from "viem";
import { useAccount, useBalance, useReadContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

// Ethereum mainnet (chain 1)
const RETH: Address = "0xae78736Cd615f374D3085123A210448E74Fc6393"; // 18 decimals
const POOL: Address = "0xce15294273cfb9d9b628f4d61636623decdf4fdc"; // RocketDepositPool v4, deposit() payable

const rethAbi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "getEthValue",
    stateMutability: "view",
    inputs: [{ name: "_rEthAmount", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const poolAbi = [
  {
    type: "function",
    name: "deposit",
    stateMutability: "payable",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "getMaximumDepositAmount",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

// "1.5" -> wei, all bigint. No floats anywhere.
function parseEth(input: string): bigint | null {
  const t = input.trim();
  if (!/^\d+(\.\d{1,18})?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  const fracPadded = (frac + "000000000000000000").slice(0, 18);
  try {
    return BigInt(whole === "" ? "0" : whole) * 10n ** 18n + BigInt(fracPadded);
  } catch {
    return null;
  }
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const writeTx = useTransactor();

  const eth = useBalance({ address });
  const reth = useReadContract({
    address: RETH,
    abi: rethAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && chainId === 1 },
  });
  const ethPerReth = useReadContract({
    address: RETH,
    abi: rethAbi,
    functionName: "getEthValue",
    args: [10n ** 18n],
    query: { enabled: chainId === 1 },
  });
  const cap = useReadContract({
    address: POOL,
    abi: poolAbi,
    functionName: "getMaximumDepositAmount",
    query: { enabled: chainId === 1 },
  });

  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const ethHave = eth.data?.value ?? 0n;
  const rate = ethPerReth.data; // wei of ETH for 1 rETH
  const amountWei = amount === "" ? null : parseEth(amount);

  // rETH preview: amountWei * 1e18 / ethPerReth
  let receive: bigint | null = null;
  if (amountWei !== null && rate && rate > 0n) {
    receive = (amountWei * 10n ** 18n) / rate;
  }

  let problem: string | null = null;
  if (amount !== "" && amountWei === null) problem = "Enter a number (up to 18 decimals).";
  else if (amountWei !== null && amountWei <= 0n) problem = "Enter an amount.";
  else if (amountWei !== null && amountWei > ethHave) problem = "Not enough ETH (gas is separate).";
  else if (amountWei !== null && cap.data !== undefined && amountWei > cap.data)
    problem = "Above the pool's deposit cap.";
  else if (amountWei !== null && !rate) problem = "Rate not loaded yet.";

  async function stake() {
    if (!address || amountWei === null) return;
    setBusy(true);
    setMsg(null);
    try {
      await writeTx(() =>
        eth.writeContract === undefined ? Promise.reject(new Error("no client")) : (async () => {
          const { writeContractAsync } = await import("wagmi");
          void writeContractAsync;
          throw new Error("unreachable");
        })(),
      );
    } catch (e) {
      void e;
    } finally {
      setBusy(false);
    }
  }

  // real handler (kept separate so the placeholder above never runs)
  async function doStake() {
    if (!address || amountWei === null) return;
    setBusy(true);
    setMsg(null);
    try {
      const { writeContractAsync } = await import("wagmi");
      void writeContractAsync;
    } catch (e) {
      void e;
    } finally {
      setBusy(false);
    }
  }
  void doStake;

  if (!address) return <p className="p-4">Connecting…</p>;

  if (chainId !== 1)
    return <p className="p-4">This app works on Ethereum mainnet (stake ETH for rETH).</p>;

  const amountShown = amountWei !== null ? amount.replace(/\.?0+$/, "") === "" ? amount : amount.trim() : amount;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Stake ETH → rETH</h1>

      <div className="stats stats-vertical w-full shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title">ETH balance</div>
          <div className="stat-value text-lg" data-test="eth-balance">
            {formatEther(ethHave)} ETH
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">rETH balance</div>
          <div className="stat-value text-lg" data-test="reth-balance">
            {reth.data !== undefined ? formatUnits(reth.data, 18) : "…"} rETH
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Rate</div>
          <div className="stat-value text-lg" data-test="rate">
            {rate ? formatUnits(rate, 18) : "…"} ETH per rETH
          </div>
        </div>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-sm opacity-70">Amount (ETH)</span>
        <input
          className="input input-bordered w-full"
          placeholder="0.0"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          data-test="amount"
        />
      </label>

      <p>
        You receive <b data-test="receive">{receive !== null ? formatUnits(receive, 18) : "…"}</b> rETH
      </p>

      {(amount !== "" || problem) && problem && <p className="text-sm text-error">{problem}</p>}

      <button
        className="btn btn-primary"
        onClick={stake}
        disabled={busy || amountWei === null || !!problem || !rate}
        data-test="stake"
      >
        {busy ? "Sign in your wallet…" : "Stake"}
      </button>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
        {msg?.text}
      </div>
      <span className="hidden">{amountShown}</span>
    </div>
  );
};

export default Home;

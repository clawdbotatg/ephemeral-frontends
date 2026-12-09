"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, erc20Abi, formatEther, parseEther } from "viem";
import { useAccount, useBalance, useReadContract, useSendTransaction } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // Ethereum, 18 decimals

const wstEthAbi = [
  {
    type: "function",
    name: "stEthPerToken",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "getWstETHByStETH",
    stateMutability: "view",
    inputs: [{ name: "_stETHAmount", type: "uint256" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

const GAS_BUFFER = parseEther("0.001");

function parseAmount(input: string): bigint | null {
  const s = input.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  try {
    return parseEther(s); // string → wei, no floats
  } catch {
    return null;
  }
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const onEthereum = chainId === 1;

  const eth = useBalance({ address, query: { enabled: !!address && onEthereum } });

  const wstBal = useReadContract({
    address: WSTETH,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && onEthereum },
  });

  const rate = useReadContract({
    address: WSTETH,
    abi: wstEthAbi,
    functionName: "stEthPerToken",
    query: { enabled: onEthereum },
  });

  const [amt, setAmt] = useState("");
  const amount = parseAmount(amt);

  const preview = useReadContract({
    address: WSTETH,
    abi: wstEthAbi,
    functionName: "getWstETHByStETH",
    args: amount !== null && amount > 0n ? [amount] : undefined,
    query: { enabled: onEthereum && amount !== null && amount > 0n },
  });

  const { sendTransactionAsync } = useSendTransaction();
  const writeTx = useTransactor();

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const haveEth = eth.data?.value ?? 0n;
  const haveWst = wstBal.data ?? 0n;

  let problem: string | null = null;
  if (amt.trim() !== "") {
    if (amount === null) problem = "Enter an amount like 1.5.";
    else if (amount <= 0n) problem = "Enter an amount above 0.";
    else if (amount > haveEth) problem = "Not enough ETH.";
  }
  const gasTight = amount !== null && amount > 0n && haveEth > amount && haveEth - amount < GAS_BUFFER;
  const canStake = onEthereum && amount !== null && amount > 0n && amount <= haveEth && !problem;

  async function stake() {
    if (amount === null || amount <= 0n) return;
    setBusy(true);
    setMsg(null);
    try {
      // Plain ETH transfer to the wstETH contract: it stakes with Lido and mints wstETH to the sender.
      await writeTx(() =>
        sendTransactionAsync({
          to: WSTETH,
          value: amount,
        }),
      );
      setMsg({ ok: true, text: `Staked ${amt.trim()} ETH — you received wstETH.` });
      setAmt("");
      await Promise.all([eth.refetch(), wstBal.refetch(), rate.refetch(), preview.refetch()]);
    } catch (e: any) {
      const text = String(e?.message ?? "");
      setMsg({
        ok: false,
        text: /reject|denied|cancel|user declined/i.test(text)
          ? "Cancelled in your wallet."
          : (e?.shortMessage ?? "The stake failed."),
      });
      await Promise.all([eth.refetch(), wstBal.refetch(), rate.refetch()]);
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;

  if (!onEthereum) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Stake ETH with Lido</h1>

      <div className="stats stats-vertical w-full shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title">Balance</div>
          <div className="stat-value text-lg">
            <b data-test="eth-balance">
              {formatEther(haveEth, 6)} ETH
            </b>
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">wstETH</div>
          <div className="stat-value text-lg">
            <b data-test="wsteth-balance">
              {formatEther(haveWst, 6)} wstETH
            </b>
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Rate</div>
          <div className="stat-value text-lg">
            {rate.data === undefined ? (
              <span className="loading loading-spinner loading-xs" data-test="rate" />
            ) : (
              <b data-test="rate">{formatEther(rate.data, 6)} ETH</b>
            )}
          </div>
          <div className="stat-desc">ETH per 1 wstETH</div>
        </div>
      </div>

      <label className="form-control w-full">
        <span className="label-text">Amount (ETH)</span>
        <input
          className="input input-bordered w-full"
          data-test="amount"
          placeholder="1.5"
          inputMode="decimal"
          value={amt}
          onChange={e => setAmt(e.target.value)}
          disabled={busy}
        />
      </label>

      <div className="text-sm opacity-80">
        You receive{" "}
        <b data-test="receive">
          {preview.data === undefined || amount === null || amount <= 0n ? "—" : `${formatEther(preview.data, 6)} wstETH`}
        </b>
      </div>

      {problem && <p className="text-sm text-error">{problem}</p>}
      {!problem && gasTight && <p className="text-sm opacity-70">Leave a little ETH for gas.</p>}

      <button className="btn btn-primary" onClick={stake} disabled={busy || !canStake} data-test="stake">
        {busy ? <span className="loading loading-spinner loading-sm" /> : "Stake"}
      </button>

      <div data-test="result" className={msg && !msg.ok ? "text-error text-sm" : "text-success text-sm"}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

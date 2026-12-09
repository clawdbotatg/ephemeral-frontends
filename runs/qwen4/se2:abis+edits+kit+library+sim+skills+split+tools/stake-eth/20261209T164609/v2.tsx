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
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

const Home: NextPage = () => {
  const { address, chainId } = useAccount();

  const eth = useBalance({ address, query: { enabled: !!address } });
  const rate = useReadContract({
    address: WSTETH,
    abi: wstEthAbi,
    functionName: "stEthPerToken",
    chainId: 1,
  });
  const wst = useReadContract({
    address: WSTETH,
    abi: wstEthAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: 1,
    query: { enabled: !!address },
  });

  const { sendTransactionAsync } = useSendTransaction();
  const writeTx = useTransactor();

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const ethHave = eth.data?.value ?? 0n;
  const wstHave = wst.data ?? 0n;
  const rateValue = rate.data ?? 0n;

  // string → bigint, no floating point
  let amount = 0n;
  let parsed = false;
  try {
    if (amt.trim() !== "") {
      amount = parseEther(amt.trim());
      parsed = true;
    }
  } catch {
    parsed = false;
  }

  // wstETH minted for `amount` wei, from the on-chain rate: amount * 1e18 / rate
  const receive = parsed && amount > 0n && rateValue > 0n ? (amount * 10n ** 18n) / rateValue : 0n;

  const problem = !parsed
    ? "Enter a valid ETH amount."
    : amount <= 0n
      ? "Enter an amount above 0."
      : amount > ethHave
        ? "Not enough ETH (leave a little for gas)."
        : null;

  async function stake() {
    if (problem || !address) return;
    setBusy(true);
    setMsg(null);
    try {
      // One call: plain ETH transfer to the wstETH contract. Lido stakes it and
      // mints wstETH to the sender. No approval needed.
      await writeTx(() =>
        sendTransactionAsync({
          to: WSTETH,
          value: amount,
          data: "0x",
        }),
      );
      setMsg({ ok: true, text: `Staked ${amt.trim()} ETH — you should have ${formatEther(receive)} wstETH.` });
      setAmt("");
      await Promise.all([eth.refetch(), wst.refetch(), rate.refetch()]);
    } catch (e: any) {
      const text = e?.shortMessage ?? e?.message ?? "It failed.";
      setMsg({ ok: false, text: /reject|denied|cancel|user/i.test(text) ? "Cancelled in the wallet." : text });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Stake ETH with Lido</h1>
      <p className="text-sm opacity-70">Your ETH is staked with Lido and wrapped as wstETH.</p>

      <div className="stats stats-vertical bg-base-200 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title text-xs">ETH balance</div>
          <div className="stat-value text-lg" data-test="eth-balance">
            {formatEther(ethHave)} ETH
          </div>
        </div>
        <div className="stat">
          <div className="stat-title text-xs">wstETH balance</div>
          <div className="stat-value text-lg" data-test="wsteth-balance">
            {formatEther(wstHave)} wstETH
          </div>
        </div>
        <div className="stat">
          <div className="stat-title text-xs">1 wstETH =</div>
          <div className="stat-value text-lg" data-test="rate">
            {rateValue > 0n ? `${formatEther(rateValue)} ETH` : "—"}
          </div>
        </div>
      </div>

      <label className="label" htmlFor="amount">
        <span className="label-text">Amount (ETH)</span>
      </label>
      <input
        id="amount"
        className="input input-bordered w-full"
        placeholder="1.5"
        inputMode="decimal"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        data-test="amount"
      />

      <p className="text-sm opacity-70">
        You will receive <b data-test="receive">{formatEther(receive)} wstETH</b>
      </p>

      {amt !== "" && problem && <p className="text-sm text-error">{problem}</p>}

      <button className="btn btn-primary" onClick={stake} disabled={busy || !!problem} data-test="stake">
        {busy ? <span className="loading loading-spinner loading-xs" /> : null}
        {busy ? "Sign in your wallet…" : "Stake"}
      </button>

      <div
        data-test="result"
        className={msg ? (msg.ok ? "text-sm text-success" : "alert alert-error text-sm") : ""}
      >
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

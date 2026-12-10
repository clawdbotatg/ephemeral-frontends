"use client";

import { useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  erc20Abi,
  formatEther,
  formatUnits,
  parseAbi,
  parseEther,
} from "viem";
import { useAccount, useBalance, useReadContract, useSendTransaction } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // Ethereum, 18 decimals
const GAS_RESERVE = parseEther("0.0005"); // keep some ETH for gas

const wstAbi = parseAbi([
  "function stEthPerToken() view returns (uint256)",
  "function getWstETHByStETH(uint256 _stETHAmount) view returns (uint256)",
]);

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const writeTx = useTransactor();
  const { sendTransactionAsync } = useSendTransaction();

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const eth = useBalance({ address });
  const wstBal = useReadContract({
    address: WSTETH,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && chainId === 1 },
  });
  const rate = useReadContract({
    address: WSTETH,
    abi: wstAbi,
    functionName: "stEthPerToken",
    query: { enabled: chainId === 1 },
  });

  let amount = 0n;
  let parseError: string | null = null;
  if (amt.trim() !== "") {
    try {
      amount = parseEther(amt); // string → bigint, no floats
    } catch {
      parseError = "Enter a valid ETH amount.";
    }
  }

  const receive = useReadContract({
    address: WSTETH,
    abi: wstAbi,
    functionName: "getWstETHByStETH",
    args: amount > 0n ? [amount] : undefined,
    query: { enabled: amount > 0n },
  });

  const ethHave = eth.data?.value ?? 0n;
  const wstHave = wstBal.data ?? 0n;

  const problem =
    parseError ??
    (amt.trim() !== "" && amount <= 0n
      ? "Enter an amount."
      : amount > 0n && amount + GAS_RESERVE > ethHave
        ? "Not enough ETH (leave some for gas)."
        : null);

  const receiveText =
    receive.data !== undefined ? `${formatUnits(receive.data, 18)} wstETH` : "—";

  async function stake() {
    setBusy(true);
    setMsg(null);
    try {
      // Plain ETH transfer to the wstETH contract: Lido mints wstETH to the sender.
      await writeTx(() => sendTransactionAsync({ to: WSTETH, value: amount }));
      setMsg({
        ok: true,
        text: `Staked ${amt} ETH. You received ${formatUnits(receive.data ?? 0n, 18)} wstETH.`,
      });
      setAmt("");
      await Promise.all([eth.refetch(), wstBal.refetch(), rate.refetch()]);
    } catch (e: any) {
      setMsg({
        ok: false,
        text: /reject|denied|cancel/i.test(e?.message ?? "")
          ? "Cancelled."
          : (e?.shortMessage ?? "The transaction failed."),
      });
      await Promise.all([eth.refetch(), wstBal.refetch(), rate.refetch()]);
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <div className="stats stats-vertical shadow bg-base-100">
        <div className="stat">
          <div className="stat-title">ETH balance</div>
          <div className="stat-value text-2xl" data-test="eth-balance">
            {formatEther(ethHave)} ETH
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">wstETH balance</div>
          <div className="stat-value text-2xl" data-test="wsteth-balance">
            {formatUnits(wstHave, 18)} wstETH
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Rate (ETH per 1 wstETH)</div>
          <div className="stat-value text-2xl" data-test="rate">
            {rate.data !== undefined ? `${formatUnits(rate.data, 18)} ETH` : "—"}
          </div>
        </div>
      </div>

      <div className="card bg-base-100 shadow p-4 flex flex-col gap-3">
        <label className="label" htmlFor="amount">
          Amount of ETH to stake
        </label>
        <div className="flex gap-2">
          <input
            id="amount"
            className="input input-bordered w-full"
            placeholder="0.0"
            inputMode="decimal"
            value={amt}
            onChange={(e) => setAmt(e.target.value)}
            data-test="amount"
          />
          <button
            className="btn"
            onClick={() => {
              const max = ethHave > GAS_RESERVE ? ethHave - GAS_RESERVE : 0n;
              setAmt(formatEther(max)); // exact wei string, no floats
            }}
            disabled={ethHave <= GAS_RESERVE}
            data-test="max"
          >
            Max
          </button>
        </div>

        <p>
          You will receive <b data-test="receive">{receiveText}</b>
        </p>

        {amt.trim() !== "" && problem && <p className="text-sm text-error">{problem}</p>}

        <button
          className="btn btn-primary"
          onClick={stake}
          disabled={busy || !!problem || amount <= 0n}
          data-test="stake"
        >
          {busy ? <span className="loading loading-spinner loading-sm" /> : null}
          {busy ? "Sign in your wallet…" : "Stake"}
        </button>

        <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
          {msg?.text}
        </div>
      </div>
    </div>
  );
};

export default Home;

"use client";

import { useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  erc20Abi,
  formatEther,
  formatUnits,
  isAddress,
  parseAbi,
  parseUnits,
} from "viem";
import { useAccount, useBalance, useReadContract, useSendTransaction } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // Ethereum mainnet

const wstEthAbi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function stEthPerToken() view returns (uint256)",
  "function getWstETHByStETH(uint256 _stETHAmount) view returns (uint256)",
]);

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const ready = !!address && chainId === 1 && isAddress(WSTETH);

  const eth = useBalance({ address, query: { enabled: ready } });
  const wstBalance = useReadContract({
    address: WSTETH,
    abi: wstEthAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: ready },
  });
  const rate = useReadContract({
    address: WSTETH,
    abi: wstEthAbi,
    functionName: "stEthPerToken",
    query: { enabled: ready },
  });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const amount = (() => {
    try {
      return parseUnits(amt, 18);
    } catch {
      return 0n;
    }
  })();

  const quote = useReadContract({
    address: WSTETH,
    abi: wstEthAbi,
    functionName: "getWstETHByStETH",
    args: [amount],
    query: { enabled: ready && amount > 0n },
  });

  const ethHave = eth.data?.value ?? 0n;
  const staking = eth.isFetching || quote.isFetching || rate.isFetching;

  const problem =
    chainId !== 1
      ? "This app works on Ethereum."
      : !/^\d*\.?\d*$/.test(amt)
        ? "Numbers only."
        : amt === ""
          ? "Enter an amount."
          : amount <= 0n
            ? "Enter an amount."
            : amount > ethHave
              ? "Not enough ETH for that amount."
              : null;

  async function stake() {
    if (!ready || !address) return;
    setBusy(true);
    setMsg(null);
    try {
      const writeTx = useTransactorSafe();
      await writeTx();
      setMsg({ ok: true, text: `Staked ${amt} ETH. You should have ${quote.data !== undefined ? formatUnits(quote.data, 18) : ""} wstETH.` });
      setAmt("");
      await Promise.all([eth.refetch(), wstBalance.refetch(), rate.refetch()]);
    } catch (e: any) {
      setMsg({
        ok: false,
        text: /reject|denied|cancel|user rejected/i.test(e?.message ?? "")
          ? "Cancelled."
          : (e?.shortMessage ?? e?.message ?? "It failed."),
      });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <div className="card bg-base-100 shadow">
        <div className="card-body p-4 gap-2">
          <div className="flex justify-between items-center">
            <span className="opacity-70">Your ETH</span>
            <b data-test="eth-balance">
              {eth.isFetching ? "…" : `${formatEther(ethHave)} ETH`}
            </b>
          </div>
          <div className="flex justify-between items-center">
            <span className="opacity-70">Your wstETH</span>
            <b data-test="wsteth-balance">
              {wstBalance.isFetching ? "…" : `${formatUnits(wstBalance.data ?? 0n, 18)} wstETH`}
            </b>
          </div>
          <div className="flex justify-between items-center">
            <span className="opacity-70">Rate</span>
            <b data-test="rate">
              {rate.isFetching || rate.data === undefined ? "…" : `${formatUnits(rate.data, 18)} ETH`}
            </b>
          </div>
        </div>
      </div>

      <label className="form-control w-full">
        <span className="label-text opacity-70">Amount to stake (ETH)</span>
        <input
          className="input input-bordered w-full"
          placeholder="0.0"
          inputMode="decimal"
          value={amt}
          onChange={e => {
            setAmt(e.target.value);
            setMsg(null);
          }}
          data-test="amount"
        />
      </label>

      <div className="flex justify-between items-center">
        <span className="opacity-70">You will receive</span>
        <b data-test="receive">
          {amount <= 0n || amt === ""
            ? "0 wstETH"
            : quote.isFetching
              ? "…"
              : `${formatUnits(quote.data ?? 0n, 18)} wstETH`}
        </b>
      </div>

      {amt !== "" && problem && <p className="text-sm text-error">{problem}</p>}

      <button
        className="btn btn-primary"
        onClick={stake}
        disabled={busy || !!problem}
        data-test="stake"
      >
        {busy ? <span className="loading loading-spinner loading-sm" /> : null}
        {busy ? "Staking…" : "Stake ETH"}
      </button>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
        {msg?.text}
      </div>
    </div>
  );
};

// Small helper so the send + toast lives in one place and stays a single wallet request.
function useTransactorSafe() {
  const { sendTransactionAsync } = useSendTransaction();
  const writeTx = useTransactor();
  return async () => {
    await writeTx(() =>
      sendTransactionAsync({
        to: WSTETH,
        data: "0x",
        value: parseUnits(document.querySelector<HTMLInputElement>('input[data-test="amount"]')?.value ?? "", 18),
      }),
    );
  };
}

export default Home;

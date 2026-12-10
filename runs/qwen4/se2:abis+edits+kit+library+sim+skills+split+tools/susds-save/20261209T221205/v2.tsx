"use client";

import { useState } from "react";
import type { NextPage } from "next";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  parseAbi,
  parseUnits,
  type Address,
} from "viem";
import { useAccount, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";
import { notification } from "~~/utils/scaffold-eth";
import { sendBatch } from "~~/utils/safeBatch";

const USDS: Address = "0xdC035D45d973E3EC169d2276DDab16f1e407384F"; // Ethereum, 18 decimals
const SUSDS: Address = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"; // ERC-4626 vault over USDS, 18 decimals

const vaultAbi = parseAbi([
  "function deposit(uint256 assets, address receiver) returns (uint256)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256)",
  "function maxWithdraw(address owner) view returns (uint256)",
  "function ssr() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
]);

const RAY = 10n ** 27n;
const SECONDS_PER_YEAR = 31_536_000;

function apy(ssr: bigint): number {
  if (ssr <= RAY) return 0;
  const g = Number(ssr) / Number(RAY);
  return (Math.exp(Math.log(g) * SECONDS_PER_YEAR) - 1) * 100;
}

function errText(e: any): string {
  const m: string = e?.shortMessage ?? e?.message ?? "";
  if (/reject|denied|cancel/i.test(m)) return "Cancelled.";
  return m.split("\n")[0] || "It failed.";
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const writeTx = useTransactor();
  const { writeContractAsync } = useWriteContract();

  const [amount, setAmount] = useState("");
  const [maxPressed, setMaxPressed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const on = !!address;
  const rightChain = chainId === 1;

  const walletUsds = useReadContract({
    address: USDS,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: on },
  });
  const position = useReadContract({
    address: SUSDS,
    abi: vaultAbi,
    functionName: "maxWithdraw",
    args: address ? [address] : undefined,
    query: { enabled: on },
  });
  const shares = useReadContract({
    address: SUSDS,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: on },
  });
  const ssr = useReadContract({
    address: SUSDS,
    abi: vaultAbi,
    functionName: "ssr",
    query: { enabled: on },
  });

  const haveUsds = walletUsds.data ?? 0n;
  const inSavings = position.data ?? 0n;
  const shareBalance = shares.data ?? 0n;

  let parsed: bigint | null = null;
  if (amount.trim() !== "") {
    try {
      parsed = parseUnits(amount.trim(), 18);
    } catch {
      parsed = null;
    }
  }

  let problem: string | null = null;
  if (amount.trim() === "") problem = "Enter an amount.";
  else if (parsed === null) problem = "Enter a number, e.g. 10.5";
  else if (parsed <= 0n) problem = "Amount must be bigger than 0.";
  else if (!maxPressed && parsed > inSavings) problem = "More than you have in savings.";
  else if (!maxPressed && parsed > haveUsds) problem = "Not enough USDS in the wallet.";

  const isMax = maxPressed && amount.trim() !== "" && parsed === inSavings;

  function refetchAll() {
    void walletUsds.refetch();
    void position.refetch();
    void shares.refetch();
    void ssr.refetch();
  }

  async function deposit() {
    if (parsed === null || parsed <= 0n) return;
    setBusy(true);
    setMsg(null);
    try {
      await sendBatch([
        { to: USDS, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [SUSDS, parsed] }) },
        { to: SUSDS, data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [parsed, address as Address] }) },
      ]);
      setMsg({ ok: true, text: `Deposited ${amount} USDS.` });
      notification.success("Deposited");
      setAmount("");
      setMaxPressed(false);
    } catch (e: any) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
      refetchAll();
    }
  }

  async function withdraw() {
    if (parsed === null || parsed <= 0n) return;
    setBusy(true);
    setMsg(null);
    try {
      if (maxPressed && shareBalance > 0n) {
        await writeTx(() =>
          writeContractAsync({
            address: SUSDS,
            abi: vaultAbi,
            functionName: "redeem",
            args: [shareBalance, address as Address, address as Address],
          }),
        );
      } else {
        await writeTx(() =>
          writeContractAsync({
            address: SUSDS,
            abi: vaultAbi,
            functionName: "withdraw",
            args: [parsed, address as Address, address as Address],
          }),
        );
      }
      setMsg({ ok: true, text: `Withdrew ${amount} USDS.` });
      notification.success("Withdrew");
      setAmount("");
      setMaxPressed(false);
    } catch (e: any) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
      refetchAll();
    }
  }

  function fillMax() {
    setAmount(formatUnits(inSavings, 18));
    setMaxPressed(true);
    setMsg(null);
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!rightChain) return <p className="p-4">This app works on Ethereum.</p>;

  const rateText = ssr.data !== undefined ? `${apy(ssr.data).toFixed(4)}%` : "…";

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <div className="card bg-base-100 shadow p-4 flex flex-col gap-2">
        <div>
          Wallet USDS: <b data-test="wallet-balance">{formatUnits(haveUsds, 18)} USDS</b>
        </div>
        <div>
          In savings: <b data-test="position">{formatUnits(inSavings, 18)} USDS</b>
        </div>
        <div>
          Savings rate: <b data-test="rate">{rateText}</b>{" "}
          <span className="opacity-60 text-sm">APY{ssr.isError ? " (unavailable)" : ""}</span>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex gap-2">
          <input
            className="input input-bordered w-full"
            placeholder="0.00"
            inputMode="decimal"
            value={amount}
            onChange={e => {
              setAmount(e.target.value);
              setMaxPressed(false);
              setMsg(null);
            }}
            data-test="amount"
          />
          <button className="btn" onClick={fillMax} disabled={busy || inSavings <= 0n} data-test="max">
            Max
          </button>
        </div>
        {problem && amount.trim() !== "" ? <p className="text-sm text-error">{problem}</p> : null}
      </div>

      <button
        className="btn btn-primary"
        onClick={deposit}
        disabled={busy || !!problem || isMax || haveUsds <= 0n}
        data-test="deposit"
      >
        {busy ? "Sign in your wallet…" : "Deposit USDS"}
      </button>

      <button
        className="btn btn-secondary"
        onClick={withdraw}
        disabled={busy || !!problem || inSavings <= 0n}
        data-test="withdraw"
      >
        Withdraw
      </button>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

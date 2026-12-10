"use client";

import { useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseAbi,
} from "viem";
import { useAccount, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";
import { sendBatch } from "~~/utils/safeBatch";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool
const A_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aBasUSDC

const DECIMALS = 6;

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function getReserveData(address asset) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))",
]);

/** string → base units, no floats, no silent truncation. null when the text is not a valid amount. */
function parseUsdc(text: string): bigint | null {
  const t = text.trim();
  if (!t || !/^\d*\.?\d*$/.test(t)) return null;
  const [whole, fraction = ""] = t.split(".");
  if (fraction.length > DECIMALS) return null;
  const scaled = BigInt(fraction + "0".repeat(DECIMALS)).toString().slice(0, DECIMALS);
  const value = BigInt(whole || "0") * 10n ** BigInt(DECIMALS) + BigInt(scaled);
  return value;
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();

  const walletBal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const position = useReadContract({
    address: A_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const reserve = useReadContract({
    address: POOL,
    abi: poolAbi,
    functionName: "getReserveData",
    args: [USDC],
  });

  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState<"" | "deposit" | "withdraw">("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const have = walletBal.data ?? 0n;
  const inAave = position.data ?? 0n;
  const rate = (reserve.data as readonly unknown[] | undefined)?.[2] as bigint | undefined;
  const apy = rate === undefined ? null : (Number(rate) / 1e27) * 100;

  const parsed = parseUsdc(amt);
  const amount = parsed ?? 0n;
  const badText = amt.trim() !== "" && parsed === null;

  const depositProblem = badText
    ? "Use a number with up to 6 decimals."
    : amount <= 0n
      ? "Enter an amount."
      : amount > have
        ? `Not enough USDC in your wallet (${formatUnits(have, DECIMALS)}).`
        : null;
  const withdrawProblem = badText
    ? "Use a number with up to 6 decimals."
    : amount <= 0n
      ? "Enter an amount."
      : amount > inAave
        ? `You only have ${formatUnits(inAave, DECIMALS)} USDC in Aave.`
        : null;

  // Withdrawing everything: Aave's balance grows each second, so a typed number leaves dust.
  const withdrawAll = amount > 0n && amount >= inAave;

  async function refresh() {
    await Promise.all([walletBal.refetch(), position.refetch(), reserve.refetch()]);
  }

  function humanError(e: unknown) {
    const text = e instanceof Error ? ((e as { shortMessage?: string }).shortMessage ?? e.message) : String(e ?? "");
    if (/reject|denied|cancel|user rejected/i.test(text)) return "Cancelled.";
    return text || "The transaction failed.";
  }

  async function deposit() {
    if (depositProblem || busy) return;
    setBusy("deposit");
    setMsg(null);
    try {
      await sendBatch([
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [POOL, amount],
          }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "supply",
            args: [USDC, amount, address as Address, 0],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, DECIMALS)} USDC.` });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
    } finally {
      setBusy("");
    }
  }

  async function withdraw() {
    if (withdrawProblem || busy) return;
    setBusy("withdraw");
    setMsg(null);
    const toWithdraw = withdrawAll ? maxUint256 : amount;
    try {
      await writeTx(() =>
        writeContractAsync({
          address: POOL,
          abi: poolAbi,
          functionName: "withdraw",
          args: [USDC, toWithdraw, address as Address],
        }),
      );
      setMsg({
        ok: true,
        text: withdrawAll
          ? "Withdrew your whole Aave position."
          : `Withdrew ${formatUnits(amount, DECIMALS)} USDC.`,
      });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
    } finally {
      setBusy("");
    }
  }

  function fillMax() {
    setMsg(null);
    setAmt(formatUnits(inAave, DECIMALS));
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">This app works on Base.</p>;

  const busyNow = busy !== "";

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <div>
        <h1 className="text-xl font-bold">Earn interest on USDC</h1>
        <p className="text-sm opacity-70">Aave v3 on Base{apy !== null ? ` · ${(apy).toFixed(4)}% APY` : ""}</p>
      </div>

      <div className="stats stats-vertical bg-base-100 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title">In your wallet</div>
          <div className="stat-value text-lg">
            <span data-test="wallet-balance">{formatUnits(have, DECIMALS)} USDC</span>
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">In Aave</div>
          <div className="stat-value text-lg">
            <span data-test="position">{formatUnits(inAave, DECIMALS)} USDC</span>
          </div>
        </div>
      </div>

      <label className="form-control w-full">
        <div className="label">
          <span className="label-text">Amount (USDC)</span>
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            onClick={fillMax}
            disabled={inAave <= 0n}
            data-test="max"
          >
            Max
          </button>
        </div>
        <input
          className="input input-bordered w-full"
          placeholder="0.00"
          inputMode="decimal"
          value={amt}
          onChange={e => setAmt(e.target.value)}
          data-test="amount"
        />
      </label>

      <div className="flex gap-2">
        <button
          className="btn btn-primary flex-1"
          onClick={deposit}
          disabled={busyNow || !!depositProblem}
          data-test="deposit"
        >
          {busy === "deposit" ? "Sign in your wallet…" : "Deposit"}
        </button>
        <button
          className="btn btn-secondary flex-1"
          onClick={withdraw}
          disabled={busyNow || !!withdrawProblem}
          data-test="withdraw"
        >
          {busy === "withdraw" ? "Sign in your wallet…" : "Withdraw"}
        </button>
      </div>

      {(amt !== "" || have <= 0n) && depositProblem && amt !== "" && (
        <p className="text-sm text-error">{depositProblem}</p>
      )}
      {amt !== "" && withdrawProblem && <p className="text-sm text-error">{withdrawProblem}</p>}
      {have === 0n && inAave === 0n && (
        <p className="text-sm opacity-70">Your wallet has no USDC to deposit yet.</p>
      )}

      <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

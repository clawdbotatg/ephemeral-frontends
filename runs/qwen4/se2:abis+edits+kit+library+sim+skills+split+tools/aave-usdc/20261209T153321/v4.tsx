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
  parseUnits,
} from "viem";
import { useAccount, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";
import { sendBatch } from "~~/utils/safeBatch";

// Aave v3 on Base
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const A_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // the position

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function getReserveData(address asset) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))",
]);

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: chainId === 8453 && !!address },
  });
  const position = useReadContract({
    address: A_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: chainId === 8453 && !!address },
  });
  const reserve = useReadContract({
    address: POOL,
    abi: poolAbi,
    functionName: "getReserveData",
    args: [USDC],
    query: { enabled: chainId === 8453 && !!address },
  });

  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const walletUsdc = usdc.data ?? 0n;
  const aaveUsdc = position.data ?? 0n;

  // Parse with bigint math only; never floats.
  let amount: bigint | null = null;
  let parseErr: string | null = null;
  if (amt.trim() !== "") {
    try {
      amount = parseUnits(amt.trim(), 6);
    } catch {
      parseErr = "Enter a valid USDC amount (up to 6 decimals).";
    }
  }

  const depositProblem =
    parseErr ??
    (amount === null || amount <= 0n
      ? "Enter an amount."
      : amount > walletUsdc
        ? "Not enough USDC in your wallet."
        : null);
  const withdrawProblem =
    parseErr ??
    (amount === null || amount <= 0n
      ? "Enter an amount."
      : amount > aaveUsdc
        ? "That is more than you have in Aave."
        : null);

  const shownProblem = depositProblem ?? withdrawProblem;
  const rate = reserve.data ? Number(reserve.data[2]) / 1e27 : null; // ray → fraction

  async function refreshAll() {
    await Promise.all([usdc.refetch(), position.refetch(), reserve.refetch()]);
  }

  function failText(e: unknown) {
    const m = e instanceof Error ? e.message : String(e ?? "");
    return /reject|denied|cancel/i.test(m) ? "Cancelled." : ((e as any)?.shortMessage ?? "It failed.");
  }

  async function deposit() {
    if (!address || depositProblem || busy) return;
    setBusy("deposit");
    setMsg(null);
    try {
      // Approve the exact amount, then supply — one signature, all or nothing.
      await sendBatch([
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [POOL, amount as bigint],
          }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "supply",
            args: [USDC, amount as bigint, address, 0],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Deposited ${amt.trim()} USDC — it earns interest now.` });
      setAmt("");
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: failText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function withdraw() {
    if (!address || withdrawProblem || busy) return;
    const typed = amount as bigint;
    // Typing the whole position (or anything past it) withdraws everything:
    // the position grows with interest, so maxUint256 leaves nothing behind.
    const all = typed >= aaveUsdc;
    setBusy("withdraw");
    setMsg(null);
    try {
      await writeTx(() =>
        writeContractAsync({
          address: POOL,
          abi: poolAbi,
          functionName: "withdraw",
          args: [USDC, all ? maxUint256 : typed, address],
        }),
      );
      setMsg({ ok: true, text: all ? "Withdrew your whole Aave position." : `Withdrew ${amt.trim()} USDC.` });
      setAmt("");
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: failText(e) });
    } finally {
      setBusy(null);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">This app works on Base.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <div className="card bg-base-100 shadow">
        <div className="card-body gap-3">
          <h2 className="card-title text-base">Your USDC</h2>
          <div className="stats stats-vertical w-full bg-base-200">
            <div className="stat py-3">
              <div className="stat-title">In your wallet</div>
              <div className="stat-value text-lg">
                <b data-test="wallet-balance">{formatUnits(walletUsdc, 6)} USDC</b>
              </div>
              <div className="stat-desc">≈ ${(Number(walletUsdc) / 1e6).toFixed(2)} (USDC ≈ $1)</div>
            </div>
            <div className="stat py-3">
              <div className="stat-title">In Aave (earning interest)</div>
              <div className="stat-value text-lg">
                <b data-test="position">{formatUnits(aaveUsdc, 6)} USDC</b>
              </div>
              <div className="stat-desc">
                ≈ ${(Number(aaveUsdc) / 1e6).toFixed(2)} (USDC ≈ $1)
                {rate !== null ? ` · APY ${(rate * 100).toFixed(2)}%` : ""}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body gap-3">
          <label className="label pb-0" htmlFor="amount">
            <span className="label-text">Amount (USDC)</span>
          </label>
          <div className="flex gap-2">
            <input
              id="amount"
              className="input input-bordered w-full"
              placeholder="0.00"
              inputMode="decimal"
              value={amt}
              onChange={e => {
                setAmt(e.target.value);
                setMsg(null);
              }}
              data-test="amount"
            />
            <button
              className="btn"
              onClick={() => {
                setAmt(formatUnits(aaveUsdc, 6));
                setMsg(null);
              }}
              disabled={aaveUsdc <= 0n || busy !== null}
              data-test="max"
            >
              Max
            </button>
          </div>

          {amt.trim() !== "" && shownProblem && <p className="text-sm text-error">{shownProblem}</p>}

          <div className="card-actions">
            <button
              className="btn btn-primary flex-1"
              onClick={deposit}
              disabled={busy !== null || !!depositProblem}
              data-test="deposit"
            >
              {busy === "deposit" ? (
                <span className="loading loading-spinner loading-sm" />
              ) : (
                "Deposit"
              )}
            </button>
            <button
              className="btn btn-secondary flex-1"
              onClick={withdraw}
              disabled={busy !== null || !!withdrawProblem}
              data-test="withdraw"
            >
              {busy === "withdraw" ? (
                <span className="loading loading-spinner loading-sm" />
              ) : (
                "Withdraw"
              )}
            </button>
          </div>

          <div data-test="result" className={msg && !msg.ok ? "text-error text-sm" : msg ? "text-success text-sm" : ""}>
            {msg?.text}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Home;

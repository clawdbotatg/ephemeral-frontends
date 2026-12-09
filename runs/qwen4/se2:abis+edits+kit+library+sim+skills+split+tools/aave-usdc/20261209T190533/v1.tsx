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
import { useAccount, useReadContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool (proxy)
const A_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aToken = the position

const DECIMALS = 6;

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function getReserveData(address asset) returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))",
]);

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const onBase = chainId === 8453;

  const enabled = !!address && onBase;

  const walletUsdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled },
  });

  const position = useReadContract({
    address: A_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled },
  });

  const reserve = useReadContract({
    address: POOL,
    abi: poolAbi,
    functionName: "getReserveData",
    args: [USDC],
    query: { enabled },
  });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState<"" | "deposit" | "withdraw">("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const have = walletUsdc.data ?? 0n;
  const inAave = position.data ?? 0n;

  let amount = 0n;
  let parseFailed = false;
  if (amt.trim() !== "") {
    try {
      amount = parseUnits(amt.trim(), DECIMALS);
    } catch {
      parseFailed = true;
    }
  }

  const depositProblem = parseFailed
    ? "Enter a number."
    : amount <= 0n
      ? "Enter an amount."
      : amount > have
        ? "Not enough USDC in the wallet."
        : null;

  const withdrawProblem = parseFailed
    ? "Enter a number."
    : amount <= 0n
      ? "Enter an amount."
      : amount > inAave
        ? "More than you have in Aave."
        : null;

  // Aave takes exact balances; a typed number leaves dust because the position grows.
  const withdrawAmount = amount >= inAave ? maxUint256 : amount;

  const rate = reserve.data ? (reserve.data as readonly unknown[])[2] as bigint | undefined : undefined;
  const apy = rate === undefined ? null : (Number(rate) / 1e27) * 100;

  async function refreshAll() {
    await Promise.all([walletUsdc.refetch(), position.refetch(), reserve.refetch()]);
  }

  function errorText(e: any) {
    const m = e?.shortMessage ?? e?.message ?? "";
    if (/reject|denied|cancel|user denied/i.test(m)) return "Cancelled in the wallet.";
    return m || "The transaction failed.";
  }

  async function deposit() {
    if (!address || !onBase || depositProblem) return;
    setBusy("deposit");
    setMsg(null);
    try {
      await sendBatch([
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [POOL, amount], // exact amount, never unlimited
          }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "supply",
            args: [USDC, amount, address, 0],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, DECIMALS)} USDC.` });
      setAmt("");
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy("");
      await refreshAll();
    }
  }

  async function withdraw() {
    if (!address || !onBase || withdrawProblem) return;
    const full = withdrawAmount === maxUint256;
    setBusy("withdraw");
    setMsg(null);
    try {
      await sendBatch([
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "withdraw",
            args: [USDC, withdrawAmount, address],
          }),
        },
      ]);
      setMsg({ ok: true, text: full ? "Withdrew your whole Aave position." : `Withdrew ${amt} USDC.` });
      setAmt("");
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy("");
      await refreshAll();
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onBase) return <p className="p-4">This app works on Base.</p>;

  const showDepositProblem = amt.trim() !== "" && depositProblem;
  const showWithdrawProblem = amt.trim() !== "" && withdrawProblem;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <div className="card bg-base-100 shadow">
        <div className="card-body gap-3">
          <h2 className="card-title text-lg">USDC savings (Aave v3, Base)</h2>

          <div className="stats stats-vertical sm:stats-horizontal w-full bg-base-200">
            <div className="stat">
              <div className="stat-title">In wallet</div>
              <div className="stat-value text-xl">
                <b data-test="wallet-balance">
                  {formatUnits(have, DECIMALS)} USDC
                </b>
              </div>
            </div>
            <div className="stat">
              <div className="stat-title">In Aave</div>
              <div className="stat-value text-xl">
                <b data-test="position">{formatUnits(inAave, DECIMALS)} USDC</b>
              </div>
            </div>
            <div className="stat">
              <div className="stat-title">Supply APY</div>
              <div className="stat-value text-xl">
                <b data-test="apy">{apy === null ? "—" : `${apy.toFixed(2)}%`}</b>
              </div>
            </div>
          </div>
        </div>
      </div>

      <label className="form-control w-full">
        <div className="label">
          <span className="label-text">Amount (USDC)</span>
        </div>
        <div className="flex gap-2">
          <input
            className="input input-bordered w-full"
            placeholder="0.00"
            inputMode="decimal"
            value={amt}
            onChange={e => setAmt(e.target.value)}
            data-test="amount"
          />
          <button
            type="button"
            className="btn"
            onClick={() => setAmt(formatUnits(inAave, DECIMALS))}
            disabled={inAave <= 0n}
            data-test="max"
          >
            Max
          </button>
        </div>
        <div className="label">
          <span className="label-text opacity-70">
            {inAave > 0n ? `Max fills with your whole Aave position.` : "You have nothing in Aave yet."}
          </span>
        </div>
      </label>

      {showDepositProblem && <p className="text-sm opacity-70">{depositProblem}</p>}
      {showWithdrawProblem && <p className="text-sm opacity-70">{withdrawProblem}</p>}

      <div className="flex gap-2">
        <button
          className="btn btn-primary flex-1"
          onClick={deposit}
          disabled={busy !== "" || !!depositProblem}
          data-test="deposit"
        >
          {busy === "deposit" ? (
            <>
              <span className="loading loading-spinner loading-xs" /> Signing…
            </>
          ) : (
            "Deposit"
          )}
        </button>
        <button
          className="btn flex-1"
          onClick={withdraw}
          disabled={busy !== "" || !!withdrawProblem}
          data-test="withdraw"
        >
          {busy === "withdraw" ? (
            <>
              <span className="loading loading-spinner loading-xs" /> Signing…
            </>
          ) : (
            "Withdraw"
          )}
        </button>
      </div>

      <div
        data-test="result"
        role="status"
        className={msg ? (msg.ok ? "text-success text-sm" : "text-error text-sm") : "text-sm"}
      >
        {msg?.text}
      </div>

      <p className="text-xs opacity-60">
        Deposit approves exactly the amount you enter, then supplies it. Withdraw sends your USDC back to this
        wallet. Interest accrues in the aToken.
      </p>
    </div>
  );
};

export default Home;

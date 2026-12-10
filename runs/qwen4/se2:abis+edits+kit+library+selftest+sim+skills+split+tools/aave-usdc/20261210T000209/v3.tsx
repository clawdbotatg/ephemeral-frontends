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

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool on Base
const A_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aUSDC, balanceOf = position
const DECIMALS = 6;

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function getReserveData(address asset) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))",
]);

const AMOUNT_RE = /^\d+(\.\d{1,6})?$/;

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const ready = !!address && chainId === 8453;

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
    query: { enabled: chainId === 8453 },
  });

  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [amt, setAmt] = useState("");
  const [whole, setWhole] = useState(false); // Max pressed → withdraw everything
  const [busy, setBusy] = useState<"" | "deposit" | "withdraw">("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const have = walletBal.data ?? 0n;
  const pos = position.data ?? 0n;

  let amount = 0n;
  if (AMOUNT_RE.test(amt.trim())) {
    try {
      amount = parseUnits(amt.trim(), DECIMALS);
    } catch {
      amount = 0n;
    }
  }
  const typed = amt.trim() !== "";

  let problem: string | null = null;
  if (typed && !AMOUNT_RE.test(amt.trim())) problem = "Use a number, up to 6 decimals.";
  else if (typed && amount <= 0n) problem = "Enter an amount.";

  let depositProblem = problem;
  if (!depositProblem && amount > have) depositProblem = `Not enough USDC in the wallet (you have ${formatUnits(have, DECIMALS)}).`;

  let withdrawProblem = problem;
  if (!withdrawProblem && amount > pos) withdrawProblem = `Not enough in Aave (you have ${formatUnits(pos, DECIMALS)} USDC).`;

  const apy = reserve.data ? (Number(BigInt(reserve.data[2])) / 1e27) * 100 : null;

  function setAmount(v: string) {
    setAmt(v);
    setWhole(false);
  }

  async function refresh() {
    await Promise.all([walletBal.refetch(), position.refetch(), reserve.refetch()]);
  }

  function errText(e: unknown) {
    const m = (e as any)?.shortMessage ?? (e as any)?.message ?? "";
    if (/reject|denied|cancel|user rejected/i.test(m)) return "Cancelled in the wallet.";
    return (m || "The transaction failed.").slice(0, 160);
  }

  async function deposit() {
    if (!address || depositProblem) return;
    setBusy("deposit");
    setMsg(null);
    try {
      await sendBatch([
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, amount] }),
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
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, DECIMALS)} USDC. It now earns interest.` });
      setAmt("");
      setWhole(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function withdraw() {
    if (!address || withdrawProblem) return;
    // Aave reads maxUint256 as "everything", so nothing is left behind as dust.
    const takeEverything = whole || amount >= pos;
    const value = takeEverything ? maxUint256 : amount;
    setBusy("withdraw");
    setMsg(null);
    try {
      await writeTx(() =>
        writeContractAsync({
          address: POOL,
          abi: poolAbi,
          functionName: "withdraw",
          args: [USDC, value, address],
        }),
      );
      const gone = takeEverything ? pos : amount;
      setMsg({ ok: true, text: `Withdrew ${formatUnits(gone, DECIMALS)} USDC.` });
      setAmt("");
      setWhole(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">This app works on Base.</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Earn interest on USDC</h1>
      <p className="text-sm opacity-70">Aave v3 on Base. 1 USDC ≈ $1.00.</p>

      <div className="stats stats-vertical bg-base-200 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title">In wallet</div>
          <div className="stat-value text-lg" data-test="wallet-balance">
            {formatUnits(have, DECIMALS)} USDC
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">In Aave</div>
          <div className="stat-value text-lg" data-test="position">
            {formatUnits(pos, DECIMALS)} USDC
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Supply APY</div>
          <div className="stat-value text-lg" data-test="apy">
            {apy === null ? "—" : `${apy.toFixed(4)}%`}
          </div>
        </div>
      </div>

      <label className="form-control w-full">
        <span className="label-text">Amount (USDC)</span>
        <div className="flex gap-2">
          <input
            className="input input-bordered w-full"
            data-test="amount"
            inputMode="decimal"
            placeholder="0.00"
            value={amt}
            onChange={e => setAmount(e.target.value)}
          />
          <button
            type="button"
            className="btn"
            data-test="max"
            disabled={pos <= 0n}
            onClick={() => {
              setAmt(formatUnits(pos, DECIMALS));
              setWhole(true);
              setMsg(null);
            }}
          >
            Max
          </button>
        </div>
      </label>

      <button
        className="btn btn-primary"
        data-test="deposit"
        disabled={!ready || !!depositProblem || busy !== ""}
        onClick={deposit}
      >
        {busy === "deposit" ? "Sign in your wallet…" : "Deposit"}
      </button>

      <button
        className="btn"
        data-test="withdraw"
        disabled={!ready || !!withdrawProblem || busy !== ""}
        onClick={withdraw}
      >
        {busy === "withdraw" ? "Sign in your wallet…" : "Withdraw"}
      </button>

      <div data-test="result" className={msg && !msg.ok ? "text-error text-sm" : "text-sm"}>
        {busy !== "" && !msg?.text ? "Waiting for the wallet…" : (msg?.text ?? "")}
      </div>
    </div>
  );
};

export default Home;

"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { encodeFunctionData, erc20Abi, formatUnits, maxUint256, parseUnits } from "viem";
import { useAccount, useReadContract } from "wagmi";
import { notification } from "~~/utils/scaffold-eth";
import { sendBatch } from "~~/utils/safeBatch";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
const POOL = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5" as const;

const poolAbi = [
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function getReserveData(address asset) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))",
] as const;

function fmt(v: bigint) {
  return `${formatUnits(v, 6)} USDC`;
}

function shortErr(e: unknown) {
  const m = (e as any)?.message ?? (e as any)?.shortMessage ?? String(e);
  if (/reject|denied|cancel|user/i.test(m)) return "Cancelled in the wallet.";
  return (e as any)?.shortMessage ?? "That did not go through.";
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();

  const walletBal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && chainId === 8453 },
  });
  const position = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    // the aToken that stands for the deposit
    args: address ? [address] : undefined,
    query: { enabled: false },
  });
  const aPosition = useReadContract({
    address: "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB" as `0x${string}`,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && chainId === 8453 },
  });
  const allowance = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "allowance",
    args: address ? [address, POOL] : undefined,
    query: { enabled: !!address && chainId === 8453 },
  });
  const reserve = useReadContract({
    address: POOL,
    abi: poolAbi,
    functionName: "getReserveData",
    args: [USDC],
    query: { enabled: chainId === 8453 },
  });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  let amount = 0n;
  try {
    amount = parseUnits(amt.trim() === "" ? "0" : amt.trim(), 6);
  } catch {
    amount = -1n;
  }

  const have = walletBal.data ?? 0n;
  const pos = aPosition.data ?? 0n;
  const allow = allowance.data ?? 0n;

  const ratePct =
    reserve.data && reserve.status === "success"
      ? (Number((reserve.data as unknown as readonly unknown[])[2] as bigint) / 1e27) * 100
      : null;

  let problem: string | null = null;
  if (amt.trim() === "" || amount < 0n) problem = "Enter an amount.";
  else if (amount === 0n) problem = "Enter an amount.";

  const depProblem = problem ?? (amount > have ? "Not enough USDC in the wallet." : null);
  const wdrProblem = problem ?? (amount > pos ? "More than you have in Aave." : null);

  function refreshAll() {
    void walletBal.refetch();
    void aPosition.refetch();
    void allowance.refetch();
  }

  async function deposit() {
    if (!address || depProblem) return;
    setBusy("deposit");
    setMsg(null);
    try {
      const calls = [
        ...(allow < amount
          ? [{ to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, amount] }) }]
          : []),
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "supply",
            args: [USDC, amount, address, 0],
          }),
        },
      ];
      await sendBatch(calls);
      setMsg({ ok: true, text: `Deposited ${fmt(amount)}.` });
      notification.success("Deposited into Aave.");
      setAmt("");
      refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: shortErr(e) });
      notification.error(shortErr(e));
    } finally {
      setBusy(null);
    }
  }

  async function withdraw() {
    if (!address || wdrProblem) return;
    setBusy("withdraw");
    setMsg(null);
    try {
      // the position grows with interest: take everything when asked for all of it
      const take = amount >= pos ? maxUint256 : amount;
      await sendBatch([
        {
          to: POOL,
          data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [USDC, take, address] }),
        },
      ]);
      setMsg({ ok: true, text: `Withdrew ${fmt(amount)}.` });
      notification.success("Withdrawn from Aave.");
      setAmt("");
      refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: shortErr(e) });
      notification.error(shortErr(e));
    } finally {
      setBusy(null);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">This app works on Base.</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Earn interest on USDC</h1>

      <div className="stats stats-vertical bg-base-100 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title">In your wallet</div>
          <div className="stat-value text-lg" data-test="wallet-balance">
            {fmt(have)}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">In Aave</div>
          <div className="stat-value text-lg" data-test="position">
            {fmt(pos)}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Supply APY</div>
          <div className="stat-value text-lg" data-test="apy">
            {ratePct === null ? "—" : `${ratePct.toFixed(2)}%`}
          </div>
        </div>
      </div>

      <label className="label" htmlFor="amt">
        <span className="label-text">Amount (USDC)</span>
      </label>
      <div className="flex gap-2">
        <input
          id="amt"
          className="input input-bordered w-full"
          data-test="amount"
          placeholder="0.00"
          inputMode="decimal"
          value={amt}
          onChange={e => setAmt(e.target.value.replace(/[^0-9.]/g, ""))}
        />
        <button
          className="btn"
          data-test="max"
          onClick={() => setAmt(pos === 0n ? "" : formatUnits(pos, 6))}
          disabled={pos === 0n}
        >
          Max
        </button>
      </div>

      <div className="flex gap-2">
        <button className="btn btn-primary flex-1" data-test="deposit" onClick={deposit} disabled={!!depProblem || busy !== null}>
          {busy === "deposit" ? "Signing…" : "Deposit"}
        </button>
        <button className="btn flex-1" data-test="withdraw" onClick={withdraw} disabled={!!wdrProblem || busy !== null}>
          {busy === "withdraw" ? "Signing…" : "Withdraw"}
        </button>
      </div>

      {(depProblem || wdrProblem) && amt.trim() !== "" && (
        <p className="text-sm opacity-70">{depProblem ?? wdrProblem}</p>
      )}
      {amt.trim() !== "" && amount >= 0n && amount > 0n && amount <= pos && (
        <p className="text-sm opacity-70">Approved: {fmt(allow)}</p>
      )}

      <div
        data-test="result"
        role="status"
        className={msg ? (msg.ok ? "text-success" : "text-error") : ""}
      >
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

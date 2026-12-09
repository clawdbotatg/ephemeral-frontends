"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, erc20Abi, formatUnits, maxUint256, parseAbi, parseUnits } from "viem";
import { useAccount, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

// Base (8453)
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool
const A_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aBasUSDC: the position
const ETH_USD: Address = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70"; // Chainlink ETH/USD, Base, 8 decimals

const poolAbi = [
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
] as const;

const linkAbi = parseAbi([
  "function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)",
]);

const DECIMALS = 6;
const fmt = (v: bigint) => `${formatUnits(v, DECIMALS)} USDC`;

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const onBase = chainId === 8453;
  const enabled = !!address && onBase;

  const walletBalance = useReadContract({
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
  const allowance = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "allowance",
    args: address ? [address, POOL] : undefined,
    query: { enabled },
  });
  const ethPrice = useReadContract({
    address: ETH_USD,
    abi: linkAbi,
    functionName: "latestRoundData",
    query: { enabled },
  });

  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  let amount = 0n;
  let invalid = false;
  try {
    amount = parseUnits(amt.trim() === "" ? "0" : amt.trim(), DECIMALS); // string math, no floats
  } catch {
    amount = -1n;
    invalid = true;
  }
  const have = walletBalance.data ?? 0n;
  const inAave = position.data ?? 0n;
  const approved = allowance.data ?? 0n;

  const round = ethPrice.data; // [roundId, answer, startedAt, updatedAt, answeredInRound]
  const usd = round ? formatUnits(round[1], 8) : null;
  const priceNote =
    usd === null
      ? "ETH price unavailable."
      : round && round[3] === 0n
        ? `≈ $${usd} per ETH (stale).`
        : `≈ $${usd} per ETH (Chainlink).`;

  const depositProblem = invalid
    ? "Enter a number."
    : amount <= 0n
      ? "Enter an amount."
      : amount > have
        ? `Not enough USDC in the wallet (${formatUnits(have, DECIMALS)}).`
        : null;
  const withdrawProblem = invalid
    ? "Enter a number."
    : amount <= 0n
      ? "Enter an amount."
      : amount > inAave
        ? `More than you have in Aave (${formatUnits(inAave, DECIMALS)}).`
        : null;

  const loading = walletBalance.isLoading || position.isLoading;

  function textOf(e: any) {
    const m = e?.shortMessage ?? e?.message ?? "";
    if (/reject|denied|cancel|user rejected/i.test(m)) return "Cancelled in your wallet.";
    if (/insufficient/i.test(m)) return "Not enough funds.";
    if (/execution reverted|revert/i.test(m)) return "The wallet refused the transaction.";
    return m ? m.slice(0, 140) : "It failed.";
  }

  async function refresh() {
    await Promise.all([walletBalance.refetch(), position.refetch(), allowance.refetch()]);
  }

  async function deposit() {
    if (!address || depositProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      if (approved < amount) {
        await writeTx(() =>
          writeContractAsync({
            address: USDC,
            abi: erc20Abi,
            functionName: "approve",
            args: [POOL, amount],
          }),
        );
        await allowance.refetch();
      }
      await writeTx(() =>
        writeContractAsync({
          address: POOL,
          abi: poolAbi,
          functionName: "supply",
          args: [USDC, amount, address, 0],
        }),
      );
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, DECIMALS)} USDC.` });
      setAmt("");
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: textOf(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!address || withdrawProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      const fresh = position.data ?? 0n;
      const all = amount >= fresh; // no dust: max means "exactly what is there"
      await writeTx(() =>
        writeContractAsync({
          address: POOL,
          abi: poolAbi,
          functionName: "withdraw",
          args: [USDC, all ? maxUint256 : amount, address],
        }),
      );
      setMsg({ ok: true, text: `Withdrew ${formatUnits(all ? fresh : amount, DECIMALS)} USDC.` });
      setAmt("");
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: textOf(e) });
    } finally {
      setBusy(false);
    }
  }

  function fillMax() {
    setMsg(null);
    setAmt(formatUnits(inAave, DECIMALS));
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onBase) return <p className="p-4">This app works on Base.</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Earn interest on USDC</h1>

      <div className="stats stats-vertical bg-base-100 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title">In your wallet</div>
          <div className="stat-value text-lg" data-test="wallet-balance">
            {loading && !walletBalance.data ? "…" : fmt(have)}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">In Aave</div>
          <div className="stat-value text-lg" data-test="position">
            {loading && !position.data ? "…" : fmt(inAave)}
          </div>
        </div>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-sm opacity-70">Amount (USDC)</span>
        <input
          className="input input-bordered w-full"
          inputMode="decimal"
          placeholder="0.00"
          value={amt}
          onChange={e => setAmt(e.target.value)}
          data-test="amount"
        />
      </label>

      <div className="flex gap-2">
        <button className="btn btn-primary flex-1" onClick={deposit} disabled={busy || !!depositProblem} data-test="deposit">
          {busy ? "Sign in your wallet…" : "Deposit"}
        </button>
        <button className="btn btn-secondary flex-1" onClick={withdraw} disabled={busy || !!withdrawProblem} data-test="withdraw">
          Withdraw
        </button>
        <button className="btn btn-ghost" onClick={fillMax} disabled={busy || inAave === 0n} data-test="max">
          Max
        </button>
      </div>

      {(amt !== "" || depositProblem) && depositProblem && (
        <p className="text-sm opacity-70">{depositProblem}</p>
      )}
      {(amt !== "" || withdrawProblem) && withdrawProblem && (
        <p className="text-sm opacity-70">{withdrawProblem}</p>
      )}

      <div className={msg ? (msg.ok ? "alert alert-success" : "alert alert-error") : ""} data-test="result">
        {msg?.text}
      </div>

      <p className="text-xs opacity-60">
        Deposited USDC is supplied to Aave v3 on Base as aBasUSDC; the balance grows with interest. {priceNote}
      </p>
    </div>
  );
};

export default Home;

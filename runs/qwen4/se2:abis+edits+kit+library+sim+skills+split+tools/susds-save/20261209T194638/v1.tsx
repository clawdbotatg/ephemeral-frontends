"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, encodeFunctionData, erc20Abi, formatUnits, parseAbi, parseUnits } from "viem";
import { useAccount, useReadContracts } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";
import { sendBatch } from "~~/utils/safeBatch";

const USDS: Address = "0xdC035D45d973E3EC169d2276DDab16f1e407384F"; // 18 decimals
const SUSDS: Address = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"; // ERC-4626 vault over USDS

const sUSDSAbi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function maxWithdraw(address owner) view returns (uint256)",
  "function ssr() view returns (uint256)",
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)",
]);

const SECONDS_PER_YEAR = 31_536_000;

function apyFromSsr(ssr: bigint): string {
  const perSecond = Number(ssr) / 1e27;
  if (!Number.isFinite(perSecond) || perSecond <= 0) return "—";
  const apy = (Math.exp(Math.log(perSecond) * SECONDS_PER_YEAR) - 1) * 100;
  return apy.toFixed(2);
}

function humanError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e ?? "");
  if (/reject|denied|cancel|user denied/i.test(raw)) return "Cancelled in the wallet.";
  return raw.length > 160 ? "The wallet rejected it." : raw || "It failed.";
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const writeTx = useTransactor();
  const [amt, setAmt] = useState("");
  const [isMax, setIsMax] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const reads = useReadContracts({
    contracts: [
      { address: USDS, abi: erc20Abi, functionName: "balanceOf", args: address ? [address] : undefined },
      { address: SUSDS, abi: sUSDSAbi, functionName: "maxWithdraw", args: address ? [address] : undefined },
      { address: SUSDS, abi: sUSDSAbi, functionName: "balanceOf", args: address ? [address] : undefined },
      { address: SUSDS, abi: sUSDSAbi, functionName: "ssr" },
    ],
    query: { enabled: !!address, refetchInterval: 15_000 },
  });

  const walletUsds = reads.data?.[0]?.status === "success" ? (reads.data[0].result as bigint) : 0n;
  const position = reads.data?.[1]?.status === "success" ? (reads.data[1].result as bigint) : 0n;
  const shares = reads.data?.[2]?.status === "success" ? (reads.data[2].result as bigint) : 0n;
  const ssr = reads.data?.[3]?.status === "success" ? (reads.data[3].result as bigint) : undefined;

  let amount = 0n;
  let parseFailed = false;
  try {
    if (amt.trim() !== "") amount = parseUnits(amt.trim(), 18);
  } catch {
    parseFailed = true;
  }

  const loading = !reads.data;
  let problem: string | null = null;
  if (amt.trim() === "") problem = "Enter an amount.";
  else if (parseFailed) problem = "Not a number.";
  else if (amount <= 0n) problem = "Enter an amount.";

  const depositProblem = problem ?? (amount > walletUsds ? "Not enough USDS." : null);
  const withdrawProblem = problem ?? (amount > position ? "Not in savings." : null);

  async function refresh() {
    await Promise.allSettled([reads.refetch()]);
  }

  async function deposit() {
    if (!address || depositProblem || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      await sendBatch([
        { to: USDS, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [SUSDS, amount] }) },
        { to: SUSDS, data: encodeFunctionData({ abi: sUSDSAbi, functionName: "deposit", args: [amount, address] }) },
      ]);
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, 18)} USDS.` });
      setAmt("");
      setIsMax(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!address || withdrawProblem || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      if (isMax) {
        await writeTx(() => ({
          address: SUSDS,
          abi: sUSDSAbi,
          functionName: "redeem",
          args: [shares, address, address] as const,
        }));
        setMsg({ ok: true, text: "Withdrew your whole position." });
      } else {
        await writeTx(() => ({
          address: SUSDS,
          abi: sUSDSAbi,
          functionName: "withdraw",
          args: [amount, address, address] as const,
        }));
        setMsg({ ok: true, text: `Withdrew ${formatUnits(amount, 18)} USDS.` });
      }
      setAmt("");
      setIsMax(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
    } finally {
      setBusy(false);
    }
  }

  function fillMax() {
    setAmt(formatUnits(position, 18));
    setIsMax(true);
    setMsg(null);
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum mainnet.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <div className="card bg-base-100 shadow p-4">
        <p>
          USDS balance <b data-test="wallet-balance">{formatUnits(walletUsds, 18)} USDS</b>
        </p>
        <p className="mt-2">
          In savings now <b data-test="position">{formatUnits(position, 18)} USDS</b>
        </p>
        <p className="mt-2">
          Savings rate <b data-test="rate">{ssr === undefined ? "—" : `${apyFromSsr(ssr)} %`}</b> per year
        </p>
      </div>

      <label className="flex flex-col gap-1 text-sm">
        <span className="opacity-70">Amount (USDS)</span>
        <input
          className="input input-bordered w-full"
          placeholder="0.00"
          inputMode="decimal"
          value={amt}
          data-test="amount"
          onChange={e => {
            setAmt(e.target.value);
            setIsMax(false);
            setMsg(null);
          }}
        />
      </label>

      <div className="flex gap-2">
        <button className="btn btn-outline btn-sm flex-1" onClick={fillMax} disabled={busy || position <= 0n} data-test="max">
          Max
        </button>
      </div>

      <div className="flex gap-2">
        <button className="btn btn-primary flex-1" onClick={deposit} disabled={busy || !!depositProblem || loading} data-test="deposit">
          {busy ? "Sign in your wallet…" : "Deposit"}
        </button>
        <button className="btn btn-secondary flex-1" onClick={withdraw} disabled={busy || !!withdrawProblem || loading} data-test="withdraw">
          Withdraw
        </button>
      </div>

      {(amt !== "" || isMax) && (depositProblem || withdrawProblem) && (
        <p className="text-sm opacity-70">{depositProblem ?? withdrawProblem}</p>
      )}

      <div data-test="result" className={msg && !msg.ok ? "text-error" : msg ? "text-success" : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

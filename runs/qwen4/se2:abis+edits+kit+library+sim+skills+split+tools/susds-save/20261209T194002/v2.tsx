"use client";

import { useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  type Hex,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  parseAbi,
  parseUnits,
} from "viem";
import { useAccount, usePublicClient, useReadContract, useSendTransaction } from "wagmi";
import { notification } from "~~/utils/scaffold-eth";
import { sendBatch } from "~~/utils/safeBatch";

const USDS: Address = "0xdC035D45d973E3EC169d2276DDab16f1e407384F"; // Ethereum, 18 dp
const SUSDS: Address = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"; // ERC-4626 vault over USDS, 18 dp

const vaultAbi = parseAbi([
  "function maxWithdraw(address owner) view returns (uint256)",
  "function ssr() view returns (uint256)",
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)",
]);

const SECONDS_PER_YEAR = 31_536_000n;

function annualPercent(ssr: bigint): number {
  // ssr is a growth factor per second in ray (1e27). Compound it into a year.
  const perSecond = Number(ssr) / 1e27;
  if (!(perSecond > 0) || !Number.isFinite(perSecond)) return 0;
  return (Math.exp(Math.log(perSecond) * Number(SECONDS_PER_YEAR)) - 1) * 100;
}

function pretty(s: string, dp = 18) {
  const f = formatUnits(BigInt(s), dp);
  return f;
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const client = usePublicClient();
  const { sendTransactionAsync } = useSendTransaction();

  const usds = useReadContract({
    address: USDS,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && chainId === 1 },
  });

  const position = useReadContract({
    address: SUSDS,
    abi: vaultAbi,
    functionName: "maxWithdraw",
    args: address ? [address] : undefined,
    query: { enabled: !!address && chainId === 1 },
  });

  const ssrRead = useReadContract({
    address: SUSDS,
    abi: vaultAbi,
    functionName: "ssr",
    query: { enabled: chainId === 1 },
  });

  const [amt, setAmt] = useState("");
  const [mode, setMode] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const balance = usds.data ?? 0n;
  const savings = position.data ?? 0n;
  const ssr = ssrRead.data ?? 0n;
  const rate = useMemo(() => (ssr > 0n ? annualPercent(ssr) : 0), [ssr]);

  const parsed = useMemo(() => {
    const s = amt.trim();
    if (s === "") return null;
    if (!/^\d+(\.\d+)?$/.test(s)) return undefined; // bad format
    if (s.replace(/^0+/, "").replace(".", "").replace(/^0+/, "") === "") return null; // zero
    try {
      const v = parseUnits(s, 18);
      return v > 0n ? v : undefined;
    } catch {
      return undefined;
    }
  }, [amt]);

  const amountError =
    amt.trim() === ""
      ? null
      : parsed === null
        ? "Enter an amount above zero."
        : parsed === undefined
          ? "Use a number like 10 or 10.5."
          : null;

  const depositProblem =
    amountError ??
    (parsed === null || parsed === undefined
      ? "Enter an amount."
      : parsed > balance
        ? "Not enough USDS."
        : null);
  const withdrawProblem =
    amountError ??
    (parsed === null || parsed === undefined
      ? "Enter an amount."
      : parsed > savings
        ? "More than you have in savings."
        : null);

  const busy = mode !== null;

  async function refetchAll() {
    await Promise.all([usds.refetch(), position.refetch(), ssrRead.refetch()]);
  }

  function fail(e: unknown) {
    const text =
      /reject|denied|cancel|user denied/i.test((e as any)?.message ?? "")
        ? "Cancelled in your wallet."
        : ((e as any)?.shortMessage ?? (e as any)?.message ?? "The transaction failed.");
    setMsg({ ok: false, text: String(text).slice(0, 160) });
    notification.error("Could not complete that action.");
  }

  async function deposit() {
    if (depositProblem || !address || parsed === null || parsed === undefined) return;
    const value = parsed;
    setMode("deposit");
    setMsg(null);
    try {
      await sendBatch([
        {
          to: USDS,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [SUSDS, value],
          }),
        },
        {
          to: SUSDS,
          data: encodeFunctionData({
            abi: vaultAbi,
            functionName: "deposit",
            args: [value, address],
          }),
        },
      ]);
      await refetchAll();
      setMsg({ ok: true, text: `Deposited ${formatUnits(value, 18)} USDS.` });
      notification.success("Deposited.");
      setAmt("");
    } catch (e) {
      fail(e);
      await refetchAll().catch(() => {});
    } finally {
      setMode(null);
    }
  }

  async function withdraw() {
    if (withdrawProblem || !address || parsed === null || parsed === undefined) return;
    const value = parsed;
    setMode("withdraw");
    setMsg(null);
    try {
      await sendTransactionAsync({
        to: SUSDS,
        data: encodeFunctionData({
          abi: vaultAbi,
          functionName: "withdraw",
          args: [value, address, address],
        }),
      });
      await refetchAll();
      setMsg({ ok: true, text: `Withdrew ${formatUnits(value, 18)} USDS.` });
      notification.success("Withdrawn.");
      setAmt("");
    } catch (e) {
      fail(e);
      await refetchAll().catch(() => {});
    } finally {
      setMode(null);
    }
  }

  async function max() {
    if (!address || !client) return;
    setMode("withdraw");
    setMsg(null);
    try {
      const fresh = await client.readContract({
        address: SUSDS,
        abi: vaultAbi,
        functionName: "maxWithdraw",
        args: [address],
      });
      setAmt(formatUnits(fresh, 18));
      await position.refetch();
      setMsg(null);
    } catch (e) {
      fail(e);
    } finally {
      setMode(null);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1)
    return <p className="p-4" data-test="result">This app works on Ethereum mainnet.</p>;

  const rateText = rate > 0 ? `${rate.toFixed(4)}%` : "—";

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-4 p-4">
      <h1 className="text-2xl font-bold">Sky Savings on USDS</h1>

      <div className="stats stats-vertical shadow sm:stats-horizontal w-full">
        <div className="stat">
          <div className="stat-title">USDS balance</div>
          <b className="stat-value text-xl" data-test="wallet-balance">
            {formatUnits(balance, 18)} USDS
          </b>
        </div>
        <div className="stat">
          <div className="stat-title">In savings now</div>
          <b className="stat-value text-xl" data-test="position">
            {formatUnits(savings, 18)} USDS
          </b>
        </div>
        <div className="stat">
          <div className="stat-title">Savings rate</div>
          <b className="stat-value text-xl" data-test="rate">
            {rateText}
          </b>
        </div>
      </div>

      <label className="form-control w-full">
        <span className="label-text">Amount (USDS)</span>
        <input
          className="input input-bordered w-full"
          placeholder="0.00"
          inputMode="decimal"
          value={amt}
          onChange={e => setAmt(e.target.value)}
          disabled={busy}
          data-test="amount"
        />
      </label>

      {amountError && <p className="text-sm text-error">{amountError}</p>}
      {!amountError && amt.trim() !== "" && (
        <p className="text-sm opacity-70">
          {depositProblem ? `Deposit: ${depositProblem}` : `Withdraw: ${withdrawProblem ?? "ok"}`}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          className="btn btn-primary"
          onClick={deposit}
          disabled={busy || !!depositProblem}
          data-test="deposit"
        >
          {mode === "deposit" ? "Sign in your wallet…" : "Deposit"}
        </button>
        <button
          className="btn"
          onClick={withdraw}
          disabled={busy || !!withdrawProblem}
          data-test="withdraw"
        >
          {mode === "withdraw" ? "Sign in your wallet…" : "Withdraw"}
        </button>
        <button className="btn btn-ghost" onClick={max} disabled={busy || savings === 0n} data-test="max">
          Max
        </button>
      </div>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
        {msg?.text}
      </div>

      <p className="text-xs opacity-60">
        Deposits approve and deposit in one wallet request. Withdrawals need no approval. The rate
        compounds every second and is shown as a yearly percent.
      </p>
    </div>
  );
};

export default Home;

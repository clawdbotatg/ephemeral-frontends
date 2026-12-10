"use client";

import { useMemo, useState } from "react";
import type { NextPage } from "next";
import { type Address, encodeFunctionData, erc20Abi, formatUnits, parseAbi, parseUnits } from "viem";
import { useAccount, useReadContracts, useWriteContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

const USDS: Address = "0xdC035D45d973E3EC169d2276DDab16f1e407384F"; // Ethereum mainnet, 18 decimals
const SUSDS: Address = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"; // sUSDS ERC-4626 vault proxy, 18 decimals

const sUsdsAbi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function maxWithdraw(address owner) view returns (uint256)",
  "function ssr() view returns (uint256)",
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)",
]);

const SECONDS_PER_YEAR = 31_536_000;
const RAY = 1e27;

function humanError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e ?? "");
  if (/reject|denied|cancel/i.test(msg)) return "Cancelled in your wallet.";
  if (/insufficient funds/i.test(msg)) return "Not enough funds to pay for that.";
  const short = (e as { shortMessage?: string } | undefined)?.shortMessage;
  return short ?? (msg.length > 140 ? "The transaction failed." : msg);
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const { writeContractAsync } = useWriteContract();

  const enabled = !!address && chainId === 1;

  const reads = useReadContracts({
    allowFailure: true,
    contracts: [
      { address: USDS, abi: erc20Abi, functionName: "balanceOf", args: address ? [address] : undefined },
      { address: SUSDS, abi: sUsdsAbi, functionName: "maxWithdraw", args: address ? [address] : undefined },
      { address: SUSDS, abi: sUsdsAbi, functionName: "balanceOf", args: address ? [address] : undefined },
      { address: SUSDS, abi: sUsdsAbi, functionName: "ssr" },
    ],
    query: { enabled },
  });

  const walletUsds = (reads.data?.[0]?.result as bigint | undefined) ?? 0n;
  const position = (reads.data?.[1]?.result as bigint | undefined) ?? 0n; // USDS you could take out
  const shares = (reads.data?.[2]?.result as bigint | undefined) ?? 0n; // sUSDS shares held
  const ssr = reads.data?.[3]?.result as bigint | undefined;

  const apy = useMemo(() => {
    if (ssr === undefined || ssr <= 0n) return null;
    const growth = Number(ssr) / RAY;
    if (!Number.isFinite(growth) || growth <= 0) return null;
    return (Math.exp(Math.log(growth) * SECONDS_PER_YEAR) - 1) * 100;
  }, [ssr]);

  const [amt, setAmt] = useState("");
  const [isMax, setIsMax] = useState(false);
  const [busy, setBusy] = useState<null | "deposit" | "withdraw">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  let amount: bigint | undefined;
  let parseFailed = false;
  const trimmed = amt.trim();
  if (trimmed !== "") {
    try {
      amount = parseUnits(trimmed, 18); // whole coins → wei, string math only
    } catch {
      amount = undefined;
      parseFailed = true;
    }
  }

  const filled = trimmed !== "";
  const depositProblem = parseFailed
    ? "That is not a number."
    : amount === undefined
      ? "Enter an amount."
      : amount <= 0n
        ? "Enter an amount above zero."
        : amount > walletUsds
          ? "Not enough USDS in your wallet."
          : null;

  const withdrawProblem = parseFailed
    ? "That is not a number."
    : amount === undefined
      ? "Enter an amount."
      : amount <= 0n
        ? "Enter an amount above zero."
        : amount > position
          ? "That is more than you have in savings."
          : null;

  function onAmountChange(v: string) {
    setAmt(v);
    setIsMax(false);
    setMsg(null);
  }

  function pressMax() {
    if (position <= 0n) return;
    setAmt(formatUnits(position, 18));
    setIsMax(true);
    setMsg(null);
  }

  async function deposit() {
    if (!address || amount === undefined || depositProblem || busy) return;
    setBusy("deposit");
    setMsg(null);
    const sent = amount;
    try {
      // one wallet request: approve the exact amount, then deposit
      await sendBatch([
        {
          to: USDS,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [SUSDS, sent] }),
        },
        {
          to: SUSDS,
          data: encodeFunctionData({ abi: sUsdsAbi, functionName: "deposit", args: [sent, address] }),
        },
      ]);
      setMsg({ ok: true, text: `Deposited ${formatUnits(sent, 18)} USDS into savings.` });
      setAmt("");
      setIsMax(false);
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
    } finally {
      setBusy(null);
      await reads.refetch();
    }
  }

  async function withdraw() {
    if (!address || amount === undefined || withdrawProblem || busy) return;
    setBusy("withdraw");
    setMsg(null);
    const sent = amount;
    try {
      if (isMax || sent >= position) {
        // take everything: redeem all shares so no dust is left behind (no approval needed)
        await writeContractAsync({ address: SUSDS, abi: sUsdsAbi, functionName: "redeem", args: [shares, address, address] });
      } else {
        await writeContractAsync({ address: SUSDS, abi: sUsdsAbi, functionName: "withdraw", args: [sent, address, address] });
      }
      setMsg({ ok: true, text: `Withdrew ${formatUnits(sent, 18)} USDS from savings.` });
      setAmt("");
      setIsMax(false);
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
    } finally {
      setBusy(null);
      await reads.refetch();
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  const loading = reads.isLoading && reads.data === undefined;
  const readFailed = reads.isError || reads.data?.some(r => r.status === "failure");

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <div className="card bg-base-100 shadow">
        <div className="card-body gap-2">
          <h2 className="card-title text-base">Sky savings rate</h2>
          <p className="text-sm opacity-70">
            Put USDS into sUSDS and earn the Sky Savings Rate. Take it out any time.
          </p>
          {readFailed && <p className="text-sm text-error">Could not read your balances.</p>}
        </div>
      </div>

      <div className="stats stats-vertical w-full shadow">
        <div className="stat">
          <div className="stat-title">USDS in wallet</div>
          <div className="stat-value text-xl" data-test="wallet-balance">
            {formatUnits(walletUsds, 18)} USDS
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">In savings now</div>
          <div className="stat-value text-xl" data-test="position">
            {loading ? "…" : `${formatUnits(position, 18)} USDS`}
          </div>
          <div className="stat-desc">{shares > 0n ? `${formatUnits(shares, 18)} sUSDS shares` : "No shares yet"}</div>
        </div>
        <div className="stat">
          <div className="stat-title">Savings rate</div>
          <div className="stat-value text-xl" data-test="rate">
            {apy === null ? (loading ? "…" : "—") : `${apy.toFixed(2)}%`}
          </div>
          <div className="stat-desc">per year, compounding</div>
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body gap-3">
          <label className="label" htmlFor="amount">
            <span className="label-text">Amount (USDS)</span>
          </label>
          <input
            id="amount"
            className="input input-bordered w-full"
            inputMode="decimal"
            placeholder="0.00"
            value={amt}
            onChange={e => onAmountChange(e.target.value)}
            data-test="amount"
          />
          <button className="btn btn-sm btn-ghost self-start" onClick={pressMax} disabled={position <= 0n || !!busy} data-test="max">
            Max
          </button>

          <button className="btn btn-primary" onClick={deposit} disabled={busy !== null || !!depositProblem} data-test="deposit">
            {busy === "deposit" ? (
              <>
                <span className="loading loading-spinner loading-sm" /> Sign in your wallet…
              </>
            ) : (
              "Deposit"
            )}
          </button>

          <button className="btn btn-secondary" onClick={withdraw} disabled={busy !== null || !!withdrawProblem} data-test="withdraw">
            {busy === "withdraw" ? (
              <>
                <span className="loading loading-spinner loading-sm" /> Sign in your wallet…
              </>
            ) : (
              "Withdraw"
            )}
          </button>

          {filled && (depositProblem || withdrawProblem) && (
            <p className="text-sm opacity-70">{depositProblem ?? withdrawProblem}</p>
          )}

          <div data-test="result" className={msg ? (msg.ok ? "text-sm text-success" : "text-sm text-error") : "text-sm"}>
            {msg?.text}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Home;

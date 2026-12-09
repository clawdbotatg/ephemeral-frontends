"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { encodeFunctionData, erc20Abi, formatUnits, parseAbi, type Address } from "viem";
import { useAccount, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";
import { sendBatch } from "~~/utils/safeBatch";

const USDS: Address = "0xdC035D45d973E3EC169d2276DDab16f1e407384F"; // Ethereum, 18 decimals
const SUSDS: Address = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"; // sUSDS, ERC-4626 over USDS

const susdsAbi = parseAbi([
  "function deposit(uint256 assets, address receiver) returns (uint256)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function maxWithdraw(address) view returns (uint256)",
  "function ssr() view returns (uint256)",
]);

const DEC = 18;
const POW18 = 10n ** 18n;
const SECONDS_PER_YEAR = 31_536_000;

/** "1.5" → 1500000000000000000n. Integer math only, no floats. */
function parseUsds(raw: string): bigint | null {
  const s = raw.trim();
  if (s === "") return null;
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [intPart, fracPart = ""] = s.split(".");
  if (fracPart.length > DEC) return null;
  const frac = BigInt((fracPart + "0".repeat(DEC)).slice(0, DEC));
  return BigInt(intPart) * POW18 + frac;
}

/** wei → plain decimal string for the input box, trailing zeros dropped. */
function weiToInput(value: bigint): string {
  const intPart = value / POW18;
  const frac = (value % POW18).toString().padStart(DEC, "0").replace(/0+$/, "");
  return frac === "" ? intPart.toString() : `${intPart}.${frac}`;
}

function errorText(e: unknown): string {
  const msg = (e as any)?.shortMessage ?? (e as any)?.message ?? "It failed.";
  return /reject|denied|cancel|user rejected/i.test(msg) ? "You cancelled." : msg.slice(0, 160);
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const [amount, setAmount] = useState("");
  const [isMax, setIsMax] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const walletBalc = useReadContract({
    address: USDS,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const position = useReadContract({
    address: SUSDS,
    abi: susdsAbi,
    functionName: "maxWithdraw",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const sharesRead = useReadContract({
    address: SUSDS,
    abi: susdsAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const ssr = useReadContract({
    address: SUSDS,
    abi: susdsAbi,
    functionName: "ssr",
    query: { enabled: !!address },
  });

  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const have = walletBalc.data ?? 0n;
  const pos = position.data ?? 0n;
  const shares = sharesRead.data ?? 0n;
  const ssrValue = ssr.data;

  const apyText =
    ssrValue === undefined
      ? null
      : ((Math.exp(Math.log(Number(ssrValue) / 1e27) * SECONDS_PER_YEAR) - 1) * 100).toFixed(4);

  const parsed = amount === "" ? null : parseUsds(amount);
  const amountWei = parsed ?? 0n;

  let problem: string | null = null;
  if (amount === "") problem = "Enter an amount.";
  else if (parsed === null) problem = "Use a plain number, at most 18 decimals.";
  else if (parsed === 0n) problem = "Enter an amount.";

  const depositProblem = problem ?? (amountWei > have ? "Not enough USDS in your wallet." : null);
  const withdrawProblem = problem ?? (amountWei > pos ? "That is more than your savings." : null);

  function refetchAll() {
    void walletBalc.refetch();
    void position.refetch();
    void sharesRead.refetch();
    void ssr.refetch();
  }

  async function deposit() {
    if (!address || depositProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      // One wallet request: approve exactly this amount, then deposit.
      await sendBatch([
        {
          to: USDS,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [SUSDS, amountWei],
          }),
        },
        {
          to: SUSDS,
          data: encodeFunctionData({
            abi: susdsAbi,
            functionName: "deposit",
            args: [amountWei, address],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Deposited ${amount} USDS.` });
      setAmount("");
      setIsMax(false);
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!address || withdrawProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      if (isMax) {
        // Everything: redeem the shares. withdraw(maxWithdraw) leaves dust while interest grows.
        await writeTx(() =>
          writeContractAsync({
            address: SUSDS,
            abi: susdsAbi,
            functionName: "redeem",
            args: [shares, address, address],
          }),
        );
        setMsg({ ok: true, text: "Withdrew all of your savings." });
      } else {
        await writeTx(() =>
          writeContractAsync({
            address: SUSDS,
            abi: susdsAbi,
            functionName: "withdraw",
            args: [amountWei, address, address],
          }),
        );
        setMsg({ ok: true, text: `Withdrew ${amount} USDS.` });
      }
      setAmount("");
      setIsMax(false);
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <h1 className="text-xl font-semibold">Sky savings on USDS</h1>

      <div className="stats stats-vertical sm:stats-horizontal shadow bg-base-100 w-full">
        <div className="stat">
          <div className="stat-title text-xs">Wallet</div>
          <b data-test="wallet-balance">{formatUnits(have, DEC)} USDS</b>
        </div>
        <div className="stat">
          <div className="stat-title text-xs">Savings</div>
          <b data-test="position">{formatUnits(pos, DEC)} USDS</b>
        </div>
        <div className="stat">
          <div className="stat-title text-xs">Rate</div>
          <b data-test="rate">{apyText === null ? "…" : `${apyText}%`}</b>
        </div>
      </div>

      <p className="text-sm opacity-70">Shares held: {formatUnits(shares, DEC)} sUSDS</p>

      <label className="form-control w-full">
        <span className="label-text text-xs">Amount (USDS)</span>
        <input
          className="input input-bordered w-full"
          placeholder="0.00"
          inputMode="decimal"
          value={amount}
          onChange={e => {
            setAmount(e.target.value);
            setIsMax(false);
            setMsg(null);
          }}
          data-test="amount"
        />
      </label>

      <button
        className="btn btn-outline btn-sm self-start"
        onClick={() => {
          if (pos === 0n) {
            setMsg({ ok: false, text: "You have no savings yet." });
            return;
          }
          setAmount(weiToInput(pos));
          setIsMax(true);
          setMsg(null);
        }}
        disabled={busy}
        data-test="max"
      >
        Max
      </button>

      {amount !== "" && problem && <p className="text-sm text-error">{problem}</p>}

      <div className="flex gap-2">
        <button
          className="btn btn-primary flex-1"
          onClick={deposit}
          disabled={busy || !!depositProblem}
          data-test="deposit"
        >
          {busy ? "Sign in your wallet…" : "Deposit"}
        </button>
        <button
          className="btn btn-secondary flex-1"
          onClick={withdraw}
          disabled={busy || !!withdrawProblem}
          data-test="withdraw"
        >
          Withdraw
        </button>
      </div>

      <div data-test="result" className={msg && !msg.ok ? "text-error text-sm" : "text-sm"}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

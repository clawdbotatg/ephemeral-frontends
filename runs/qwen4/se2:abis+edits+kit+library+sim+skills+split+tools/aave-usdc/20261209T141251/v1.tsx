"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, erc20Abi, maxUint256, parseAbi } from "viem";
import { useAccount, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aUSDC = the position

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function getReserveData(address asset) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))",
]);

// --- string <-> bigint in USDC's 6 decimals. No floats, ever. ---
const UNITS = 10n ** 6n;

function parseUsdc(input: string): bigint | null {
  const s = input.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  if (frac.length > 6) return null;
  return BigInt(whole === "" ? "0" : whole) * UNITS + BigInt((frac + "000000").slice(0, 6));
}

/** 4 decimals, no commas, never Number(). */
function show4(v: bigint): string {
  const w = v / 10000n;
  const f = (v % 10000n).toString().padStart(4, "0");
  return `${w}.${f}`;
}

/** Full precision for the amount box: 1500000n -> "1.5", 1000000n -> "1". */
function toInput(v: bigint): string {
  const whole = (v / UNITS).toString();
  const frac = (v % UNITS).toString().padStart(6, "0").replace(/0+$/, "");
  return frac === "" ? whole : `${whole}.${frac}`;
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const onBase = chainId === 8453;
  const enabled = !!address && onBase;

  const walletBal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const position = useReadContract({
    address: AUSDC,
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
    query: { enabled },
  });

  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const have = walletBal.data ?? 0n;
  const pos = position.data ?? 0n;

  const amount = parseUsdc(amt);
  const badInput = amt.trim() !== "" && amount === null;
  const amtValid = amount !== null && amount > 0n;

  const depositError = !amtValid ? null : amount! > have ? "Not enough USDC in the wallet." : null;
  const withdrawError = !amtValid ? null : amount! > pos ? "That is more than you have in Aave." : null;

  const rate = reserve.data ? reserve.data[2] : undefined;
  const apy = rate === undefined ? null : `${((Number(rate) / 1e27) * 100).toFixed(2)}%`;

  async function refresh() {
    await Promise.all([walletBal.refetch(), position.refetch(), reserve.refetch()]);
  }

  async function deposit() {
    if (!address || !amtValid || depositError) return;
    const value = amount!;
    setBusy(true);
    setMsg(null);
    try {
      setStage("Approve");
      await writeTx(() =>
        writeContractAsync({ address: USDC, abi: erc20Abi, functionName: "approve", args: [POOL, value] }),
      );
      setStage("Deposit");
      await writeTx(() =>
        writeContractAsync({
          address: POOL,
          abi: poolAbi,
          functionName: "supply",
          args: [USDC, value, address, 0],
        }),
      );
      setMsg({ ok: true, text: `Deposited ${amt.trim()} USDC into Aave.` });
      setAmt("");
      await refresh();
    } catch (e: any) {
      setMsg({
        ok: false,
        text: /reject|denied|cancel|user denied/i.test(e?.message ?? e?.shortMessage ?? "")
          ? "Cancelled."
          : (e?.shortMessage ?? "The deposit failed."),
      });
    } finally {
      setStage("");
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!address || !amtValid || withdrawError) return;
    // Whole position (or more than it) -> max, so nothing is left behind.
    const value = amount! >= pos ? maxUint256 : amount!;
    setBusy(true);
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
      setMsg({ ok: true, text: `Withdrew ${amt.trim()} USDC from Aave.` });
      setAmt("");
      await refresh();
    } catch (e: any) {
      setMsg({
        ok: false,
        text: /reject|denied|cancel|user denied/i.test(e?.message ?? e?.shortMessage ?? "")
          ? "Cancelled."
          : (e?.shortMessage ?? "The withdrawal failed."),
      });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onBase) return <p className="p-4">This app works on Base.</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Earn interest on USDC — Aave v3 on Base</h1>

      <div className="stats stats-vertical bg-base-200 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title text-xs">In your wallet</div>
          <div className="stat-value text-lg" data-test="wallet-balance">
            {show4(have)} USDC
          </div>
        </div>
        <div className="stat">
          <div className="stat-title text-xs">In Aave</div>
          <div className="stat-value text-lg" data-test="position">
            {show4(pos)} USDC
          </div>
        </div>
        <div className="stat">
          <div className="stat-title text-xs">Supply APY</div>
          <div className="stat-value text-lg" data-test="apy">
            {apy ?? "—"}
          </div>
        </div>
      </div>

      <label className="flex flex-col gap-1 text-sm">
        <span className="opacity-70">USDC amount</span>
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
        <button
          className="btn btn-primary flex-1"
          onClick={deposit}
          disabled={busy || !enabled || !amtValid || !!depositError}
          data-test="deposit"
        >
          {busy && stage === "Approve"
            ? "Approving…"
            : busy && stage === "Deposit"
              ? "Depositing…"
              : "Deposit"}
        </button>
        <button
          className="btn btn-secondary flex-1"
          onClick={withdraw}
          disabled={busy || !enabled || !amtValid || !!withdrawError}
          data-test="withdraw"
        >
          {busy ? "Withdrawing…" : "Withdraw"}
        </button>
        <button
          className="btn btn-ghost"
          onClick={() => setAmt(toInput(pos))}
          disabled={busy || pos === 0n}
          data-test="max"
        >
          Max
        </button>
      </div>

      {(amt.trim() !== "" || busy) && (badInput || depositError || withdrawError) && (
        <p className="text-sm text-error">
          {badInput ? "Enter a USDC amount (up to 6 decimals)." : (depositError ?? withdrawError)}
        </p>
      )}

      <div data-test="result" className={msg ? (msg.ok ? "text-success" : "text-error") : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

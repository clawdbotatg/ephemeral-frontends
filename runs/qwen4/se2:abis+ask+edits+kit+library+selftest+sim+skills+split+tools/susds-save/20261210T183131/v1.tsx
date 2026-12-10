"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, encodeFunctionData, erc20Abi, formatUnits, parseUnits } from "viem";
import { useAccount, useReadContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

const USDS: Address = "0xdC035D45d973E3EC169d2276DDab16f1e407384F"; // 18 decimals
const SUSDS: Address = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"; // ERC-4626 over USDS, 18 decimals

const SUSDS_ABI = [
  { name: "balanceOf", type: "function", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "uint256" }] },
  { name: "convertToAssets", type: "function", stateMutability: "view", inputs: [{ name: "", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { name: "maxWithdraw", type: "function", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "uint256" }] },
  { name: "previewDeposit", type: "function", stateMutability: "view", inputs: [{ name: "", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { name: "deposit", type: "function", stateMutability: "nonpayable", inputs: [{ name: "assets", type: "uint256" }, { name: "receiver", type: "address" }], outputs: [{ type: "uint256" }] },
  { name: "withdraw", type: "function", stateMutability: "nonpayable", inputs: [{ name: "assets", type: "uint256" }, { name: "receiver", type: "address" }, { name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  { name: "redeem", type: "function", stateMutability: "nonpayable", inputs: [{ name: "shares", type: "uint256" }, { name: "receiver", type: "address" }, { name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  { name: "ssr", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;

const SECONDS_PER_YEAR = 31_536_000;

function apyFromSsr(ssr?: bigint): string | null {
  if (ssr === undefined || ssr <= 0n) return null;
  const perSecond = Number(ssr) / 1e27;
  const apy = (Math.exp(Math.log(perSecond) * SECONDS_PER_YEAR) - 1) * 100;
  if (!Number.isFinite(apy)) return null;
  return apy.toFixed(2);
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const enabled = !!address;

  const usdsBal = useReadContract({
    address: USDS,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled },
  });

  const shares = useReadContract({
    address: SUSDS,
    abi: SUSDS_ABI,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled },
  });

  const position = useReadContract({
    address: SUSDS,
    abi: SUSDS_ABI,
    functionName: "convertToAssets",
    args: [shares.data ?? 0n],
    query: { enabled && shares.data !== undefined },
  });

  const maxOut = useReadContract({
    address: SUSDS,
    abi: SUSDS_ABI,
    functionName: "maxWithdraw",
    args: address ? [address] : undefined,
    query: { enabled },
  });

  const ssr = useReadContract({
    address: SUSDS,
    abi: SUSDS_ABI,
    functionName: "ssr",
    query: { enabled },
  });

  const [depAmt, setDepAmt] = useState("");
  const [wdAmt, setWdAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const walletUsds = usdsBal.data ?? 0n;
  const myShares = shares.data ?? 0n;
  const myPosition = position.data ?? 0n;
  const takeOutNow = maxOut.data ?? 0n;

  let depositWei = 0n;
  try {
    depositWei = parseUnits(depAmt.trim() === "" ? "0" : depAmt.trim(), 18);
  } catch {}

  let withdrawWei = 0n;
  try {
    withdrawWei = parseUnits(wdAmt.trim() === "" ? "0" : wdAmt.trim(), 18);
  } catch {}

  const depositShares = depositWei > 0n ? depositWei : undefined;
  const preview = useReadContract({
    address: SUSDS,
    abi: SUSDS_ABI,
    functionName: "previewDeposit",
    args: [depositShares ?? 0n],
    query: { enabled: enabled && depositShares !== undefined },
  });

  const depositProblem =
    depAmt.trim() === ""
      ? null
      : depositWei <= 0n
        ? "Enter an amount."
        : depositWei > walletUsds
          ? "Not enough USDS."
          : null;

  const withdrawProblem =
    wdAmt.trim() === ""
      ? null
      : withdrawWei <= 0n
        ? "Enter an amount."
        : withdrawWei > myPosition
          ? "More than your position."
          : withdrawWei > takeOutNow
            ? "More than the vault can pay out now."
            : null;

  function refetchAll() {
    usdsBal.refetch();
    shares.refetch();
    position.refetch();
    maxOut.refetch();
    ssr.refetch();
    preview.refetch();
  }

  async function deposit() {
    if (!address || depositProblem || depositWei <= 0n) return;
    setBusy(true);
    setMsg(null);
    try {
      await sendBatch([
        { to: USDS, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [SUSDS, depositWei] }) },
        { to: SUSDS, data: encodeFunctionData({ abi: SUSDS_ABI, functionName: "deposit", args: [depositWei, address] }) },
      ]);
      setMsg({ ok: true, text: `Deposited ${formatUnits(depositWei, 18)} USDS.` });
      setDepAmt("");
      refetchAll();
    } catch (e: any) {
      setMsg({ ok: false, text: /reject|denied|cancel|user denied/i.test(e?.message ?? "") ? "Cancelled." : (e?.shortMessage ?? e?.message ?? "Deposit failed.") });
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!address || withdrawProblem || withdrawWei <= 0n) return;
    setBusy(true);
    setMsg(null);
    try {
      await sendBatch([
        { to: SUSDS, data: encodeFunctionData({ abi: SUSDS_ABI, functionName: "withdraw", args: [withdrawWei, address, address] }) },
      ]);
      setMsg({ ok: true, text: `Withdrew ${formatUnits(withdrawWei, 18)} USDS.` });
      setWdAmt("");
      refetchAll();
    } catch (e: any) {
      setMsg({ ok: false, text: /reject|denied|cancel|user denied/i.test(e?.message ?? "") ? "Cancelled." : (e?.shortMessage ?? e?.message ?? "Withdraw failed.") });
    } finally {
      setBusy(false);
    }
  }

  async function withdrawAll() {
    if (!address || myShares <= 0n) return;
    setBusy(true);
    setMsg(null);
    try {
      // Read the live share balance so interest accrued since the page loaded is included.
      const live = await (async () => {
        const r = await fetchShares();
        return r;
      })();
      await sendBatch([
        { to: SUSDS, data: encodeFunctionData({ abi: SUSDS_ABI, functionName: "redeem", args: [live, address, address] }) },
      ]);
      setMsg({ ok: true, text: "Withdrew your whole position." });
      setWdAmt("");
      refetchAll();
    } catch (e: any) {
      setMsg({ ok: false, text: /reject|denied|cancel|user denied/i.test(e?.message ?? "") ? "Cancelled." : (e?.shortMessage ?? e?.message ?? "Withdraw failed.") });
    } finally {
      setBusy(false);
    }
  }

  // Small helper: refetch then return the fresh share balance.
  async function fetchShares(): Promise<bigint> {
    const r = await shares.refetch();
    return (r.data ?? myShares) as bigint;
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  const apy = apyFromSsr(ssr.data);

  return (
    <div className="flex flex-col gap-4 p-4 max-w-lg mx-auto w-full">
      <h1 className="text-xl font-semibold">Sky Savings Rate on USDS</h1>

      <div className="stats stats-vertical sm:stats-horizontal shadow bg-base-100 w-full">
        <div className="stat">
          <div className="stat-title">Wallet USDS</div>
          <div className="stat-value text-lg" data-test="wallet-usds">{formatUnits(walletUsds, 18)} USDS</div>
        </div>
        <div className="stat">
          <div className="stat-title">Earning</div>
          <div className="stat-value text-lg" data-test="position">{formatUnits(myPosition, 18)} USDS</div>
        </div>
        <div className="stat">
          <div className="stat-title">Rate</div>
          <div className="stat-value text-lg" data-test="apy">{apy === null ? "—" : `${apy}%`}</div>
        </div>
      </div>

      <p className="text-sm opacity-70" data-test="shares">
        {formatUnits(myShares, 18)} sUSDS shares
      </p>

      <div className="card bg-base-100 shadow p-4 flex flex-col gap-3">
        <div className="font-medium">Deposit USDS</div>
        <div className="flex gap-2">
          <input
            className="input input-bordered w-full"
            inputMode="decimal"
            placeholder="0.0"
            value={depAmt}
            onChange={e => setDepAmt(e.target.value)}
            data-test="amount"
          />
          <button
            type="button"
            className="btn"
            onClick={() => setDepAmt(formatUnits(walletUsds, 18))}
            disabled={walletUsds <= 0n}
            data-test="amount-max"
          >
            Max
          </button>
        </div>
        <div className="text-sm opacity-70">
          You get {preview.data !== undefined ? `${formatUnits(preview.data, 18)} sUSDS` : "—"}
        </div>
        {depAmt && depositProblem && <p className="text-sm text-error">{depositProblem}</p>}
        <button className="btn btn-primary" onClick={deposit} disabled={busy || !!depositProblem} data-test="deposit">
          {busy ? "Sign in your wallet…" : "Deposit"}
        </button>
      </div>

      <div className="card bg-base-100 shadow p-4 flex flex-col gap-3">
        <div className="font-medium">Withdraw</div>
        <div className="flex gap-2">
          <input
            className="input input-bordered w-full"
            inputMode="decimal"
            placeholder="0.0"
            value={wdAmt}
            onChange={e => setWdAmt(e.target.value)}
            data-test="withdraw-amount"
          />
          <button
            type="button"
            className="btn"
            onClick={() => setWdAmt(formatUnits(takeOutNow, 18))}
            disabled={takeOutNow <= 0n}
            data-test="withdraw-max"
          >
            Max
          </button>
        </div>
        <div className="text-sm opacity-70">You can take out {formatUnits(takeOutNow, 18)} USDS now.</div>
        {wdAmt && withdrawProblem && <p className="text-sm text-error">{withdrawProblem}</p>}
        <button className="btn btn-primary" onClick={withdraw} disabled={busy || !!withdrawProblem} data-test="withdraw">
          Withdraw
        </button>
        <button className="btn btn-outline" onClick={withdrawAll} disabled={busy || myShares <= 0n} data-test="withdraw-all">
          Withdraw everything
        </button>
      </div>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : msg ? "text-success" : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

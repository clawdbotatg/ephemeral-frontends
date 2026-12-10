"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, erc20Abi, formatEther, formatUnits, parseAbi, parseEther } from "viem";
import { useAccount, useBalance, useReadContract, useReadContracts, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

// Base WETH9 — canonical. deposit() is payable (wrap); withdraw(uint256) burns WETH for ETH.
const WETH: Address = "0x4200000000000000000000000000000000000006";
// Chainlink ETH / USD on Base, used only to put a dollar figure next to the numbers.
const ETH_USD: Address = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70";
// Wrap spends ETH from the wallet, so Max keeps a little back for gas.
const GAS_RESERVE = 5n * 10n ** 14n; // 0.0005 ETH

const BASE = 8453;

const feedAbi = parseAbi([
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

const wethAbi = parseAbi([
  "function deposit() payable",
  "function withdraw(uint256 wad)",
]);

const AMOUNT = /^\d*\.?\d*$/;

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const onBase = chainId === BASE;

  const eth = useBalance({
    address,
    query: { enabled: !!address },
  });
  const weth = useReadContract({
    address: WETH,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const symbol = useReadContract({
    address: WETH,
    abi: erc20Abi,
    functionName: "symbol",
    query: { enabled: onBase },
  });
  const priceRead = useReadContracts({
    contracts: [
      { address: ETH_USD, abi: feedAbi, functionName: "decimals" },
      { address: ETH_USD, abi: feedAbi, functionName: "latestRoundData" },
    ],
    query: { enabled: onBase },
  });

  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [tab, setTab] = useState<"wrap" | "unwrap">("wrap");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const ethWei = eth.data?.value ?? 0n;
  const wethWei = weth.data ?? 0n;
  const totalWei = ethWei + wethWei;
  const token = symbol.data ?? "WETH";

  const feedDecimals = priceRead.data?.[0]?.status === "success" ? Number(priceRead.data[0].result) : null;
  const answer = priceRead.data?.[1]?.status === "success" ? priceRead.data[1].result : undefined;
  const usdPerEth =
    feedDecimals !== null && answer && typeof answer[1] === "bigint"
      ? Number(formatUnits(answer[1], feedDecimals))
      : null;

  const dollars = (wei: bigint) =>
    usdPerEth === null ? null : `~$${((Number(formatEther(wei)) || 0) * usdPerEth).toFixed(2)}`;

  // Whole coins in, wei out. Never a float.
  function parseAmount(s: string): bigint | null {
    const t = s.trim();
    if (t === "" || !AMOUNT.test(t)) return null;
    const frac = t.includes(".") ? t.split(".")[1] : "";
    if (frac.length > 18) return null; // wei is the smallest unit
    try {
      return parseEther(t);
    } catch {
      return null;
    }
  }

  const amount = parseAmount(amt);

  const problemFor = (which: "wrap" | "unwrap"): string | null => {
    if (amount === null) return amt.trim() === "" ? "Enter an amount." : "That is not an amount.";
    if (amount === 0n) return "Enter an amount.";
    if (which === "wrap") {
      if (amount > ethWei) return "Not enough ETH.";
      if (amount + GAS_RESERVE > ethWei) return "Keep ~0.0005 ETH back for gas.";
    } else {
      if (amount > wethWei) return `Not enough ${token}.`;
    }
    return null;
  };

  const maxFor = (which: "wrap" | "unwrap") =>
    which === "wrap" ? (ethWei > GAS_RESERVE ? ethWei - GAS_RESERVE : 0n) : wethWei;

  const problem = problemFor(tab);

  async function act(which: "wrap" | "unwrap") {
    setTab(which);
    const err = problemFor(which);
    if (err || amount === null || !address) {
      setMsg({ ok: false, text: err ?? "Enter an amount." });
      return;
    }
    const wei = amount;
    setBusy(true);
    setMsg(null);
    try {
      if (which === "wrap") {
        await writeTx(() =>
          writeContractAsync({ address: WETH, abi: wethAbi, functionName: "deposit", value: wei }),
        );
        setMsg({ ok: true, text: `Wrapped ${formatEther(wei)} ${token}.` });
      } else {
        await writeTx(() => writeContractAsync({ address: WETH, abi: wethAbi, functionName: "withdraw", args: [wei] }));
        setMsg({ ok: true, text: `Unwrapped ${formatEther(wei)} ETH.` });
      }
      setAmt("");
      await Promise.all([eth.refetch(), weth.refetch()]);
    } catch (e: any) {
      const raw = e?.shortMessage ?? e?.message ?? "It failed.";
      setMsg({ ok: false, text: /reject|denied|cancel/i.test(raw) ? "Cancelled in the wallet." : raw });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onBase) return <p className="p-4">This app works on Base.</p>;

  const usd = dollars(totalWei);

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <div>
        <h1 className="text-xl font-semibold">Wrap &amp; unwrap ETH</h1>
        <p className="text-sm opacity-70">
          ETH in and {token} out, 1:1. No approvals — wrapping sends ETH with the call, unwrapping pulls your {token}.
        </p>
      </div>

      <div className="stats stats-vertical bg-base-200 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title">ETH</div>
          <div className="stat-value text-xl" data-test="wallet-balance">
            {formatEther(ethWei)} ETH
          </div>
          <div className="stat-desc" data-test="wallet-balance-usd">
            {usdPerEth === null ? "price unavailable" : dollars(ethWei) ?? ""}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">{token}</div>
          <div className="stat-value text-xl" data-test="weth-balance">
            {formatEther(wethWei)} {token}
          </div>
          <div className="stat-desc" data-test="weth-balance-usd">
            {usdPerEth === null ? "" : dollars(wethWei) ?? ""}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Total</div>
          <div className="stat-value text-xl" data-test="total-balance">
            {formatEther(totalWei)} ETH
          </div>
          <div className="stat-desc" data-test="total-balance-usd">
            {usd ?? (usdPerEth === null ? "price unavailable" : "")}
          </div>
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body gap-3 p-4">
          <div className="tabs tabs-boxed w-full">
            <button
              className={`tab flex-1 ${tab === "wrap" ? "tab-active" : ""}`}
              data-test="tab-wrap"
              onClick={() => setTab("wrap")}
            >
              Wrap
            </button>
            <button
              className={`tab flex-1 ${tab === "unwrap" ? "tab-active" : ""}`}
              data-test="tab-unwrap"
              onClick={() => setTab("unwrap")}
            >
              Unwrap
            </button>
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-sm opacity-70">Amount ({tab === "wrap" ? "ETH" : token})</span>
            <div className="flex gap-2">
              <input
                className="input input-bordered w-full"
                placeholder="0.0"
                inputMode="decimal"
                autoComplete="off"
                value={amt}
                onChange={e => setAmt(e.target.value)}
                data-test="amount"
              />
              <button
                type="button"
                className="btn"
                onClick={() => setAmt(formatEther(maxFor(tab)))}
                data-test="max"
              >
                Max
              </button>
            </div>
          </label>

          {amount !== null && amount > 0n && usdPerEth !== null && (
            <p className="text-sm opacity-70" data-test="amount-usd">
              ≈ ${((Number(formatEther(amount)) || 0) * usdPerEth).toFixed(2)}
            </p>
          )}

          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              className="btn btn-primary flex-1"
              onClick={() => act("wrap")}
              disabled={busy || !!problemFor("wrap")}
              data-test="wrap"
            >
              {busy && tab === "wrap" ? <span className="loading loading-spinner loading-sm" /> : null}
              Wrap ETH
            </button>
            <button
              className="btn btn-secondary flex-1"
              onClick={() => act("unwrap")}
              disabled={busy || !!problemFor("unwrap")}
              data-test="unwrap"
            >
              {busy && tab === "unwrap" ? <span className="loading loading-spinner loading-sm" /> : null}
              Unwrap {token}
            </button>
          </div>

          {problem && !busy && <p className="text-sm opacity-70">{problem}</p>}

          <div
            data-test="result"
            className={msg ? (msg.ok ? "alert alert-success text-sm" : "alert alert-error text-sm") : ""}
            role="status"
          >
            {msg?.text}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Home;

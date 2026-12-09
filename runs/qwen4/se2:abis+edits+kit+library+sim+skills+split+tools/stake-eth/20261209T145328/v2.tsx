"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, erc20Abi, formatUnits, isAddress } from "viem";
import { useAccount, useBalance, useReadContract, useSendTransaction } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // Lido wstETH, Ethereum mainnet, 18 decimals

const wstEthAbi = [
  "function balanceOf(address) view returns (uint256)",
  "function stEthPerToken() view returns (uint256)",
  "function getWstETHByStETH(uint256) view returns (uint256)",
] as const;

// integer-only formatting: truncate base-unit string to `digits` decimals (no floats)
function fmt(value: bigint, digits: number): string {
  const s = formatUnits(value, 18);
  const [whole, frac = ""] = s.split(".");
  return frac.length === 0 ? whole : `${whole}.${frac.slice(0, digits)}`;
}

const AMOUNT_RE = /^\d+(\.\d{1,18})?$/;

// narrow any read result to a bigint (or undefined)
function asBig(v: unknown): bigint | undefined {
  return typeof v === "bigint" ? v : undefined;
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const writeTx = useTransactor();
  const { sendTransactionAsync } = useSendTransaction();

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // --- reads (all through wagmi, through the wallet) ---
  const eth = useBalance({
    address,
    query: { enabled: !!address },
  });
  const wstEthBal = useReadContract({
    address: WSTETH,
    abi: wstEthAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const rate = useReadContract({
    address: WSTETH,
    abi: wstEthAbi,
    functionName: "stEthPerToken",
  });

  // --- amount parsing: string → bigint, never through a float ---
  let amountWei = 0n;
  let parseOk = amt === "";
  if (amt !== "") {
    if (AMOUNT_RE.test(amt)) {
      try {
        amountWei = BigInt(amt.replace(".", "").padEnd(19, "0")); // 18 decimals
        if (amt.includes(".")) {
          const [whole, frac] = amt.split(".");
          amountWei = BigInt(whole + frac.padEnd(18, "0"));
        }
      } catch {
        parseOk = false;
      }
    } else {
      parseOk = false;
    }
  }
  // cross-check the manual parse with viem's integer parser
  try {
    if (parseOk && amt !== "" && BigInt(formatUnitsToWei(amt)) !== amountWei) parseOk = false;
  } catch {
    parseOk = false;
  }

  const preview = useReadContract({
    address: WSTETH,
    abi: wstEthAbi,
    functionName: "getWstETHByStETH",
    args: [amountWei],
    query: { enabled: parseOk && amountWei > 0n && chainId === 1 },
  });

  const ethBal = asBig(eth.data?.value) ?? 0n;
  const wstBal = asBig(wstEthBal.data) ?? 0n;

  // --- validation before asking the wallet ---
  let problem: string | null = null;
  if (chainId !== 1) problem = "This app works on Ethereum mainnet.";
  else if (amt !== "" && !parseOk) problem = "Enter a valid ETH amount.";
  else if (amt === "") problem = "Enter an amount.";
  else if (amountWei <= 0n) problem = "Enter an amount greater than 0.";
  else if (amountWei + 100000000000000n > ethBal)
    problem = "Not enough ETH (leave a little for gas).";
  else if (preview.isError) problem = "Could not preview the wstETH for this amount.";

  async function stake() {
    if (!address || problem || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      // One request to the wallet: a plain ETH transfer to the wstETH contract.
      // Lido stakes it and mints wstETH to the sender in the same call. No approval.
      await writeTx(() =>
        sendTransactionAsync({
          to: WSTETH,
          value: amountWei,
        }),
      );
      setMsg({ ok: true, text: `Staked ${amt} ETH.` });
      setAmt("");
      // refresh every number on the page
      await Promise.all([eth.refetch(), wstEthBal.refetch(), rate.refetch(), preview.refetch()]);
    } catch (e: any) {
      const text = e?.shortMessage ?? e?.message ?? "The transaction failed.";
      setMsg({ ok: false, text: /reject|denied|cancel/i.test(text) ? "Cancelled." : text });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum mainnet.</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <h1 className="text-2xl font-bold">Stake ETH with Lido</h1>
      <p className="text-sm opacity-70">
        Stake ETH and receive wstETH. One wallet signature, one transaction.
      </p>

      <div className="stats stats-vertical w-full shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title">ETH balance</div>
          <div className="stat-value text-xl" data-test="eth-balance">
            {fmt(ethBal, 6)} ETH
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">wstETH balance</div>
          <div className="stat-value text-xl" data-test="wsteth-balance">
            {fmt(wstBal, 6)} wstETH
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Rate (ETH per 1 wstETH)</div>
          <div className="stat-value text-xl" data-test="rate">
            {asBig(rate.data) !== undefined ? fmt(asBig(rate.data) as bigint, 6) : "…"} ETH
          </div>
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body">
          <label className="label" htmlFor="amount">
            Amount (ETH)
          </label>
          <input
            id="amount"
            className="input input-bordered w-full"
            placeholder="0.0"
            inputMode="decimal"
            value={amt}
            onChange={e => setAmt(e.target.value.trim())}
            disabled={busy}
            data-test="amount"
          />
          <p className="text-sm opacity-70">
            You will receive{" "}
            <b data-test="receive">
              {asBig(preview.data) !== undefined && parseOk && amountWei > 0n
                ? fmt(asBig(preview.data) as bigint, 6)
                : "—"}{" "}
              wstETH
            </b>
          </p>
          {problem && amt !== "" && <p className="text-sm text-error">{problem}</p>}
          <button
            className="btn btn-primary"
            onClick={stake}
            disabled={busy || !!problem}
            data-test="stake"
          >
            {busy ? "Confirm in your wallet…" : "Stake"}
          </button>
          <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
            {msg?.text ?? ""}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Home;

// integer helper: "1.5" → wei bigint, string math only
function formatUnitsToWei(s: string): bigint {
  const [whole, frac = ""] = s.split(".");
  return BigInt((whole === "" ? "0" : whole) + frac.padEnd(18, "0"));
}

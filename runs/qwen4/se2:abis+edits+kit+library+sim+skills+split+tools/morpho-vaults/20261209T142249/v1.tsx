"use client";

import { useCallback, useEffect, useState } from "react";
import type { NextPage } from "next";
import {
  erc20Abi,
  formatUnits,
  isAddress,
  parseAbi,
  parseUnits,
  type Address,
} from "viem";
import { useAccount, usePublicClient, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const DECIMALS = 6;
const BASE_CHAIN_ID = 8453;

const vaultAbi = parseAbi([
  "function asset() view returns (address)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256 assets)",
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)",
]);

type Vault = { address: Address; name: string; apy: number | null };

const LIST_QUERY = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;

/** 6-decimal bigint → a plain, fixed decimal string. Never floats. */
function usd(n: bigint | undefined): string {
  const s = formatUnits(n ?? 0n, DECIMALS);
  const [whole, frac] = s.split(".");
  return `${whole}.${(frac ?? "").padEnd(2, "0").slice(0, DECIMALS)}`;
}

function rate(n: number | null | undefined): string {
  return typeof n === "number" && Number.isFinite(n) ? `${(n * 100).toFixed(2)}%` : "—";
}

function errText(e: unknown): string {
  const m = (e as any)?.message ?? (e as any)?.shortMessage ?? "";
  if (/reject|denied|cancel|user rejected/i.test(m)) return "Cancelled in the wallet.";
  if (/insufficient/i.test(m)) return "Not enough funds for that.";
  return (e as any)?.shortMessage || "That transaction failed.";
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [vaults, setVaults] = useState<Vault[]>([]);
  const [listErr, setListErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Address | null>(null);
  const [amt, setAmt] = useState("");
  const [maxed, setMaxed] = useState(false);
  const [busy, setBusy] = useState<null | "deposit" | "withdraw">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const onBase = chainId === BASE_CHAIN_ID;

  /* ---- vault list: Morpho API, then verified on chain with asset() ---- */
  const loadVaults = useCallback(async () => {
    if (!publicClient || !onBase) return;
    setLoading(true);
    setListErr(null);
    try {
      const res = await fetch("https://api.morpho.org/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query: LIST_QUERY,
          variables: { c: [BASE_CHAIN_ID], a: [USDC], n: 6 },
        }),
      });
      const json = await res.json();
      const items: any[] = json?.data?.vaults?.items ?? [];
      const good: Vault[] = [];
      for (const it of items) {
        if (!it?.address || !isAddress(it.address)) continue;
        const vAddr = it.address as Address;
        try {
          const asset = await publicClient.readContract({
            address: vAddr,
            abi: vaultAbi,
            functionName: "asset",
          });
          if ((asset as Address).toLowerCase() !== USDC.toLowerCase()) continue; // not USDC: drop it
          good.push({
            address: vAddr,
            name: it.name ?? "Vault",
            apy: typeof it?.state?.netApy === "number" ? it.state.netApy : null,
          });
        } catch {
          /* unreadable contract: not a USDC vault we can use */
        }
      }
      setVaults(good);
      setSelected(prev => (prev && good.some(v => v.address === prev) ? prev : good[0]?.address ?? null));
      if (!good.length) setListErr("No USDC vaults found.");
    } catch {
      setListErr("Could not load the vault list.");
    } finally {
      setLoading(false);
    }
  }, [publicClient, onBase]);

  useEffect(() => {
    void loadVaults();
  }, [loadVaults]);

  /* ---- reads (all through the wallet's connection) ---- */
  const walletBal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && onBase },
  });

  const selectedAsset = useReadContract({
    address: selected ?? undefined,
    abi: vaultAbi,
    functionName: "asset",
    query: { enabled: !!selected && onBase },
  });

  const shares = useReadContract({
    address: selected ?? undefined,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: address && selected ? [address] : undefined,
    query: { enabled: !!address && !!selected && onBase },
  });

  const position = useReadContract({
    address: selected ?? undefined,
    abi: vaultAbi,
    functionName: "convertToAssets",
    args: [shares.data ?? 0n],
    query: { enabled: shares.data !== undefined && !!selected && onBase },
  });

  const allowance = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "allowance",
    args: address && selected ? [address, selected] : undefined,
    query: { enabled: !!address && !!selected && onBase },
  });

  const have = walletBal.data ?? 0n;
  const pos = position.data ?? 0n;

  let amount = 0n;
  let amountError: string | null = null;
  if (amt.trim() === "") {
    /* nothing typed yet */
  } else {
    try {
      if (!/^\d*\.?\d*$/.test(amt.trim()) || amt.trim() === "." ) throw new Error("bad");
      amount = parseUnits(amt.trim() === "" ? "0" : amt.trim(), DECIMALS);
    } catch {
      amountError = "Enter a number.";
    }
  }

  const vaultReady =
    !!selected &&
    isAddress(selected) &&
    !!selectedAsset.data &&
    (selectedAsset.data as Address).toLowerCase() === USDC.toLowerCase();

  const depositProblem =
    !onBase
      ? null
      : !vaultReady
        ? "Pick a USDC vault first."
        : amountError
          ? amountError
          : amount <= 0n
            ? "Enter an amount."
            : amount > have
              ? `Only ${usd(have)} USDC in the wallet.`
              : null;

  const withdrawProblem =
    !onBase
      ? null
      : !vaultReady
        ? "Pick a USDC vault first."
        : amountError
          ? amountError
          : amount <= 0n
            ? "Enter an amount."
            : amount > pos
              ? `Only ${usd(pos)} USDC in that vault.`
              : null;

  async function refreshAll() {
    await Promise.all([
      walletBal.refetch(),
      shares.refetch(),
      position.refetch(),
      allowance.refetch(),
    ]);
  }

  async function doDeposit() {
    if (!address || !selected || !publicClient || !onBase || depositProblem) return;
    setBusy("deposit");
    setMsg(null);
    try {
      // fresh on-chain read, never a local flag
      const freshAllowance = await publicClient.readContract({
        address: USDC,
        abi: erc20Abi,
        functionName: "allowance",
        args: [address, selected],
      });
      if (freshAllowance < amount) {
        // exact amount only
        await writeTx(() =>
          writeContractAsync({
            address: USDC,
            abi: erc20Abi,
            functionName: "approve",
            args: [selected, amount],
          }),
        );
      }
      await writeTx(() =>
        writeContractAsync({
          address: selected,
          abi: vaultAbi,
          functionName: "deposit",
          args: [amount, address],
        }),
      );
      setMsg({ ok: true, text: `Deposited ${amt} USDC.` });
      setAmt("");
      setMaxed(false);
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function doWithdraw() {
    if (!address || !selected || !publicClient || !onBase || withdrawProblem) return;
    setBusy("withdraw");
    setMsg(null);
    try {
      // read the share balance just before sending; take everything via redeem so nothing is left behind
      const full = maxed || amount >= pos;
      if (full) {
        const freshShares = await publicClient.readContract({
          address: selected,
          abi: vaultAbi,
          functionName: "balanceOf",
          args: [address],
        });
        if (freshShares === 0n) throw new Error("Nothing to withdraw.");
        await writeTx(() =>
          writeContractAsync({
            address: selected,
            abi: vaultAbi,
            functionName: "redeem",
            args: [freshShares, address, address],
          }),
        );
      } else {
        await writeTx(() =>
          writeContractAsync({
            address: selected,
            abi: vaultAbi,
            functionName: "withdraw",
            args: [amount, address, address],
          }),
        );
      }
      setMsg({ ok: true, text: `Withdrew ${amt} USDC.` });
      setAmt("");
      setMaxed(false);
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  function pickMax() {
    setAmt(usd(pos));
    setMaxed(true);
    setMsg(null);
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onBase) return <p className="p-4">This app works on Base.</p>;

  const picked = vaults.find(v => v.address === selected);

  return (
    <div className="flex flex-col gap-4 p-4 max-w-lg mx-auto w-full">
      <div className="card bg-base-100 shadow p-4">
        <p className="text-sm opacity-70">Wallet USDC</p>
        <b className="text-2xl" data-test="wallet-balance">
          {usd(have)} USDC
        </b>
        <p className="text-xs opacity-60">≈ ${usd(have)} at $1.00 / USDC</p>
      </div>

      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Top USDC vaults</h2>
        <button className="btn btn-xs btn-ghost" onClick={() => void loadVaults()} disabled={loading}>
          {loading ? "Loading…" : "Refresh list"}
        </button>
      </div>

      {listErr && <div className="alert alert-error text-sm">{listErr}</div>}
      {loading && !vaults.length && <span className="loading loading-spinner loading-sm" />}

      <div className="flex flex-col gap-2">
        {vaults.map(v => (
          <button
            key={v.address}
            data-test="vault"
            data-address={v.address}
            onClick={() => {
              setSelected(v.address);
              setAmt("");
              setMaxed(false);
              setMsg(null);
            }}
            className={`card p-3 text-left ${
              v.address === selected ? "bg-base-200 border border-primary" : "bg-base-100 shadow"
            }`}
          >
            <div className="flex justify-between items-center gap-2">
              <span className="font-medium truncate">{v.name}</span>
              <b data-test="vault-rate">{rate(v.apy)}</b>
            </div>
            <span className="text-xs opacity-60 break-all">{v.address}</span>
          </button>
        ))}
      </div>

      {selected && (
        <div className="card bg-base-100 shadow p-4 flex flex-col gap-3">
          <div className="flex justify-between items-baseline">
            <div>
              <p className="text-sm opacity-70">In {picked?.name ?? "vault"}</p>
              <b className="text-xl" data-test="position">
                {usd(pos)} USDC
              </b>
            </div>
            <div className="text-right">
              <p className="text-sm opacity-70">Rate</p>
              <b>{rate(picked?.apy ?? null)}</b>
            </div>
          </div>

          <div className="flex gap-2 items-center">
            <input
              className="input input-bordered w-full"
              placeholder="0.00"
              inputMode="decimal"
              value={amt}
              data-test="amount"
              onChange={e => {
                setAmt(e.target.value);
                setMaxed(false);
                setMsg(null);
              }}
            />
            <button
              className="btn btn-ghost"
              data-test="max"
              onClick={pickMax}
              disabled={pos === 0n}
            >
              Max
            </button>
          </div>
          <p className="text-xs opacity-60">
            Allowance for this vault: {usd(allowance.data ?? 0n)} USDC
          </p>

          <div className="flex gap-2">
            <button
              className="btn btn-primary flex-1"
              data-test="deposit"
              onClick={doDeposit}
              disabled={busy !== null || !!depositProblem}
            >
              {busy === "deposit" ? (
                <span className="loading loading-spinner loading-xs" />
              ) : (
                "Deposit"
              )}
            </button>
            <button
              className="btn btn-secondary flex-1"
              data-test="withdraw"
              onClick={doWithdraw}
              disabled={busy !== null || !!withdrawProblem}
            >
              {busy === "withdraw" ? (
                <span className="loading loading-spinner loading-xs" />
              ) : (
                "Withdraw"
              )}
            </button>
          </div>

          {((amt !== "" && depositProblem) || (maxed && withdrawProblem)) && (
            <p className="text-sm text-error">{withdrawProblem ?? depositProblem}</p>
          )}

          <div data-test="result" className={msg && !msg.ok ? "text-error text-sm" : "text-success text-sm"}>
            {msg?.text}
          </div>
        </div>
      )}
    </div>
  );
};

export default Home;

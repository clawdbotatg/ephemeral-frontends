"use client";

import { useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  parseAbi,
  parseUnits,
} from "viem";
import { useAccount, useReadContract, useReadContracts } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const BASE_CHAIN_ID = 8453;
const ZERO: Address = "0x0000000000000000000000000000000000000000";

const erc4626Abi = parseAbi([
  "function asset() view returns (address)",
  "function balanceOf(address owner) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets, uint256 shares)",
]);

type ApiVault = {
  address: string;
  name: string;
  state: { totalAssetsUsd: number | null; netApy: number | null } | null;
};

const GRAPHQL = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy}}}}`;

const pct = (apy: number | null | undefined) =>
  apy === null || apy === undefined || !Number.isFinite(apy) ? "—" : `${(apy * 100).toFixed(2)}%`;

// whole 6-decimal units → dollars with 2 decimals, integer math only
const usd = (v: bigint) => {
  const whole = v / 1_000_000n;
  const cents = ((v / 10_000n) % 100n).toString().padStart(2, "0");
  return `${whole}.${cents}`;
};

const Home: NextPage = () => {
  const { address, chainId } = useAccount();

  const [apiVaults, setApiVaults] = useState<ApiVault[]>([]);
  const [listErr, setListErr] = useState<string | null>(null);
  const [picked, setPicked] = useState<Address | null>(null);
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // --- vault list from Morpho's API (the one allowed outside call) ---
  useEffect(() => {
    if (chainId !== BASE_CHAIN_ID) return;
    let dead = false;
    (async () => {
      try {
        const res = await fetch("https://api.morpho.org/graphql", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            query: GRAPHQL,
            variables: { c: [BASE_CHAIN_ID], a: [USDC], n: 6 },
          }),
        });
        const json = await res.json();
        const items: ApiVault[] = json?.data?.vaults?.items ?? [];
        if (!dead) setApiVaults(items);
      } catch {
        if (!dead) setListErr("Could not load vaults. Try again.");
      }
    })();
    return () => {
      dead = true;
    };
  }, [chainId]);

  // --- on-chain check: the vault must actually hold USDC ---
  const assetReads = useReadContracts({
    contracts: apiVaults.map((v) => ({
      address: v.address as Address,
      abi: erc4626Abi,
      functionName: "asset" as const,
    })),
    query: { enabled: apiVaults.length > 0 },
  });

  const vaults = useMemo(() => {
    const out: (ApiVault & { apy: number | null })[] = [];
    apiVaults.forEach((v, i) => {
      const r = assetReads.data?.[i];
      if (r?.status === "success" && (r.result as Address)?.toLowerCase() === USDC.toLowerCase())
        out.push({ ...v, apy: v.state?.netApy ?? null });
    });
    return out;
  }, [apiVaults, assetReads.data]);

  // --- wallet USDC ---
  const walletBal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });

  // --- picked vault: shares, then the position in USDC ---
  const sharesRead = useReadContract({
    address: picked ?? undefined,
    abi: erc4626Abi,
    functionName: "balanceOf",
    args: address && picked ? [address] : undefined,
    query: { enabled: !!address && !!picked },
  });
  const shares = sharesRead.data;

  const positionRead = useReadContract({
    address: picked ?? undefined,
    abi: erc4626Abi,
    functionName: "convertToAssets",
    args: shares !== undefined && picked ? [shares] : undefined,
    query: { enabled: !!address && !!picked && shares !== undefined },
  });

  const have = walletBal.data ?? 0n;
  const position = positionRead.data ?? 0n;
  const pickedVault = vaults.find((v) => v.address.toLowerCase() === picked?.toLowerCase()) ?? null;

  let amount = 0n;
  let parseErr: string | null = null;
  if (amt.trim() !== "") {
    try {
      amount = parseUnits(amt.trim(), 6); // string → bigint, never a float
    } catch {
      parseErr = "Use a number with up to 6 decimals.";
    }
  }

  const noVault = !picked;
  const tooMuch = parseErr ? false : amount > position;
  let problem: string | null = null;
  if (parseErr) problem = parseErr;
  else if (amt.trim() === "" || amount <= 0n) problem = "Enter an amount.";
  else if (noVault) problem = "Pick a vault.";
  else if (tooMuch) problem = "That is more than your position.";
  else if (amount > have) problem = "Not enough USDC in your wallet.";

  async function refresh() {
    await Promise.all([walletBal.refetch(), sharesRead.refetch(), positionRead.refetch()]);
  }

  function describe(e: unknown) {
    const m = String((e as any)?.message ?? (e as any)?.shortMessage ?? "");
    if (/reject|denied|cancel|user refused/i.test(m)) return "Cancelled in the wallet.";
    return (e as any)?.shortMessage || "The transaction failed.";
  }

  async function deposit() {
    if (!address || !picked || problem) return;
    setBusy(true);
    setMsg(null);
    try {
      await sendBatch([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [picked, amount] }) },
        { to: picked, data: encodeFunctionData({ abi: erc4626Abi, functionName: "deposit", args: [amount, address] }) },
      ]);
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, 6)} USDC.` });
      setAmt("");
    } catch (e) {
      setMsg({ ok: false, text: describe(e) });
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!address || !picked || problem) return;
    setBusy(true);
    setMsg(null);
    try {
      // Full position (what Max fills in) → redeem every share, so nothing is left behind.
      if (amount >= position) {
        const whole = (await sharesRead.refetch()).data ?? 0n;
        if (whole <= 0n) throw new Error("No shares to redeem.");
        await sendBatch([
          { to: picked, data: encodeFunctionData({ abi: erc4626Abi, functionName: "redeem", args: [whole, address, address] }) },
        ]);
        setMsg({ ok: true, text: `Withdrew your whole ${pickedVault?.name ?? "vault"} position.` });
      } else {
        await sendBatch([
          { to: picked, data: encodeFunctionData({ abi: erc4626Abi, functionName: "withdraw", args: [amount, address, address] }) },
        ]);
        setMsg({ ok: true, text: `Withdrew ${formatUnits(amount, 6)} USDC.` });
      }
      setAmt("");
    } catch (e) {
      setMsg({ ok: false, text: describe(e) });
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== BASE_CHAIN_ID) return <p className="p-4">This app works on Base.</p>;

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-4 p-4">
      <div className="card bg-base-100 shadow">
        <div className="card-body p-4">
          <h2 className="text-sm opacity-70">USDC in your wallet</h2>
          <b data-test="wallet-balance" className="text-2xl">
            {formatUnits(have, 6)} USDC
          </b>
          <span className="text-sm opacity-70">≈ ${usd(have)}</span>
        </div>
      </div>

      <h3 className="font-medium">Top USDC vaults</h3>
      {listErr && <p className="text-sm text-error">{listErr}</p>}
      {assetReads.isLoading || (vaults.length === 0 && !listErr) ? (
        <span className="loading loading-spinner loading-sm" />
      ) : null}

      {vaults.map((v) => (
        <button
          key={v.address}
          data-test="vault"
          data-address={v.address}
          onClick={() => {
            setPicked(v.address as Address);
            setAmt("");
            setMsg(null);
          }}
          className={`card bg-base-100 shadow text-left ${
            picked?.toLowerCase() === v.address.toLowerCase() ? "outline outline-2 outline-primary" : ""
          }`}
        >
          <div className="card-body flex-row items-center justify-between p-4">
            <div className="flex flex-col">
              <span className="font-medium">{v.name}</span>
              <span className="text-xs opacity-70">
                {v.state?.totalAssetsUsd ? `$${Math.round(v.state.totalAssetsUsd).toLocaleString()} total` : "size unknown"}
              </span>
            </div>
            <b data-test="vault-rate" className="text-lg">
              {pct(v.apy)}
            </b>
          </div>
        </button>
      ))}

      {picked && (
        <div className="card bg-base-100 shadow">
          <div className="card-body flex-col gap-3 p-4">
            <div className="flex flex-col">
              <span className="text-sm opacity-70">Your position in {pickedVault?.name ?? picked}</span>
              <b data-test="position" className="text-xl">
                {positionRead.isLoading && shares !== undefined ? "…" : formatUnits(position, 6)} USDC
              </b>
              <span className="text-xs opacity-70">Rate {pct(pickedVault?.apy)}</span>
            </div>

            <div className="flex gap-2">
              <input
                className="input input-bordered w-full"
                placeholder="0.00"
                inputMode="decimal"
                value={amt}
                onChange={(e) => setAmt(e.target.value)}
                data-test="amount"
              />
              <button
                className="btn"
                data-test="max"
                disabled={busy || position <= 0n}
                onClick={() => setAmt(formatUnits(position, 6))}
              >
                Max
              </button>
            </div>

            {(amt || problem) && problem && <p className="text-sm opacity-70">{problem}</p>}

            <div className="flex gap-2">
              <button
                className="btn btn-primary flex-1"
                data-test="deposit"
                disabled={busy || !!problem || have < amount}
                onClick={deposit}
              >
                {busy ? "Sign in your wallet…" : "Deposit"}
              </button>
              <button className="btn flex-1" data-test="withdraw" disabled={busy || !!problem} onClick={withdraw}>
                {busy ? "Sign in your wallet…" : "Withdraw"}
              </button>
            </div>
          </div>
        </div>
      )}

      <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

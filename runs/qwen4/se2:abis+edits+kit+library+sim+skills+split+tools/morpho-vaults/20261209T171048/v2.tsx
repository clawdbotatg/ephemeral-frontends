"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  isAddress,
  parseAbi,
  parseUnits,
} from "viem";
import { useAccount, useReadContract, useReadContracts } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

const BASE = 8453;
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals

const vaultAbi = parseAbi([
  "function asset() view returns (address)",
  "function balanceOf(address owner) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function deposit(uint256 assets, address receiver)",
  "function withdraw(uint256 assets, address receiver, address owner)",
  "function redeem(uint256 shares, address receiver, address owner)",
]);

type ApiVault = { address: Address; name: string; apy: number | null; usd: number | null };

/** whole coins in, base units out. Never touches float math. */
function parseAmount(input: string, decimals = 6): bigint | null {
  let t = input.trim();
  if (!t) return null;
  if (t.endsWith(".")) t = t.slice(0, -1);
  if (!/^\d*(\.\d*)?$/.test(t)) return null;
  if (t === "." || t === "") return null;
  const frac = t.split(".")[1] ?? "";
  if (frac.length > decimals) return null;
  try {
    return parseUnits(t, decimals);
  } catch {
    return null;
  }
}

/** base units out, readable string in (at least `min` decimals, trimmed zeros after). */
function show(value: bigint, decimals = 6, min = 2) {
  const [whole, frac = ""] = formatUnits(value, decimals).split(".");
  let f = frac.slice(0, decimals).replace(/0+$/, "");
  if (f.length < min) f = f.padEnd(min, "0");
  return f ? `${whole}.${f}` : whole;
}

function apyText(apy: number | null) {
  return apy === null || !Number.isFinite(apy) ? "—" : `${(apy * 100).toFixed(2)}%`;
}

function usdText(usd: number | null) {
  if (usd === null || !Number.isFinite(usd)) return "—";
  return `$${usd.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

function errText(e: unknown) {
  const m = (e as any)?.message ?? (e as any)?.shortMessage ?? String(e ?? "");
  if (/reject|denied|cancel|user denied/i.test(m)) return "Cancelled in the wallet.";
  return (e as any)?.shortMessage || "The transaction failed.";
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const onBase = chainId === BASE;

  // ---- vault list from Morpho's API (the one allowed outside call) ----
  const [raw, setRaw] = useState<ApiVault[]>([]);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const loadVaults = useCallback(async () => {
    setLoading(true);
    setListError(null);
    try {
      const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
      const res = await fetch("https://api.morpho.org/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, variables: { c: [BASE], a: [USDC], n: 6 } }),
      });
      const json = await res.json();
      if (!res.ok || json?.errors?.length) {
        setListError(json?.errors?.[0]?.message ?? "Morpho API error.");
        setRaw([]);
        return;
      }
      const items: any[] = json?.data?.vaults?.items ?? [];
      setRaw(
        items
          .filter((i) => isAddress(i.address))
          .map((i) => ({
            address: i.address as Address,
            name: String(i.name ?? "Vault"),
            apy: typeof i?.state?.netApy === "number" ? i.state.netApy : null,
            usd: typeof i?.state?.totalAssetsUsd === "number" ? i.state.totalAssetsUsd : null,
          })),
      );
    } catch {
      setListError("Could not load the vault list.");
      setRaw([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (onBase) void loadVaults();
  }, [onBase, loadVaults]);

  // never trust the API's addresses: check asset() == USDC on chain
  const contracts = useMemo(
    () => raw.map((v) => ({ address: v.address, abi: vaultAbi, functionName: "asset" as const })),
    [raw],
  );
  const checks = useReadContracts({
    contracts,
    query: { enabled: onBase && contracts.length > 0 },
  });

  const vaults = useMemo(
    () =>
      raw.filter((v, i) => {
        const r = checks.data?.[i] as any;
        return r?.status === "success" && String(r.data).toLowerCase() === USDC.toLowerCase();
      }),
    [raw, checks.data],
  );

  // ---- wallet USDC ----
  const bal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && onBase },
  });

  // ---- picked vault ----
  const [picked, setPicked] = useState<Address | null>(null);
  const vault = picked && vaults.some((v) => v.address === picked) ? picked : null;

  const shares = useReadContract({
    address: vault ?? undefined,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: address && vault ? [address] : undefined,
    query: { enabled: !!vault && !!address && onBase },
  });

  const position = useReadContract({
    address: vault ?? undefined,
    abi: vaultAbi,
    functionName: "convertToAssets",
    args: shares.data !== undefined && vault ? [shares.data] : undefined,
    query: { enabled: !!vault && shares.data !== undefined && onBase },
  });

  const held = bal.data ?? 0n;
  const sharesBig = shares.data ?? 0n;
  const posBig = position.data ?? 0n;

  // ---- amount ----
  const [input, setInput] = useState("");
  const amount = parseAmount(input);
  const invalidNumber = input.trim() !== "" && amount === null;

  const isFull = posBig > 0n && amount !== null && amount * 1000n >= posBig * 999n;

  const depositProblem = !vault
    ? "Pick a vault first."
    : invalidNumber
      ? "Enter a valid amount (max 6 decimals)."
      : amount === null || amount <= 0n
        ? "Enter an amount."
        : amount > held
          ? `Not enough USDC (you have ${show(held)}).`
          : null;

  const withdrawProblem = !vault
    ? "Pick a vault first."
    : invalidNumber
      ? "Enter a valid amount (max 6 decimals)."
      : amount === null || amount <= 0n
        ? "Enter an amount."
        : !isFull && amount > posBig
          ? `You only have ${show(posBig)} USDC in this vault.`
          : isFull && sharesBig === 0n
            ? "No shares to redeem."
            : null;

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function refreshAll() {
    await Promise.all([
      bal.refetch().catch(() => {}),
      shares.refetch().catch(() => {}),
      position.refetch().catch(() => {}),
    ]);
  }

  async function deposit() {
    if (!vault || !address || depositProblem || amount === null) return;
    setBusy(true);
    setMsg(null);
    try {
      await sendBatch([
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [vault, amount],
          }),
        },
        {
          to: vault,
          data: encodeFunctionData({
            abi: vaultAbi,
            functionName: "deposit",
            args: [amount, address],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Deposited ${input} USDC.` });
      setInput("");
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!vault || !address || withdrawProblem || amount === null) return;
    setBusy(true);
    setMsg(null);
    try {
      // withdrawing everything must leave nothing behind: redeem the whole share balance
      const data = isFull
        ? encodeFunctionData({
            abi: vaultAbi,
            functionName: "redeem",
            args: [sharesBig, address, address],
          })
        : encodeFunctionData({
            abi: vaultAbi,
            functionName: "withdraw",
            args: [amount, address, address],
          });
      await sendBatch([{ to: vault, data }]);
      setMsg({ ok: true, text: `Withdrew ${input} USDC.` });
      setInput("");
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  function fillMax() {
    if (posBig <= 0n) return;
    setInput(show(posBig, 6, 2));
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onBase) return <p className="p-4">This app works on Base.</p>;

  const pickedVault = vaults.find((v) => v.address === vault) ?? null;

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Earn interest on USDC</h1>

      <p>
        USDC in your wallet:{" "}
        <b data-test="wallet-balance">
          {bal.data === undefined ? "…" : `${show(held)} USDC`}
        </b>
      </p>

      {listError && (
        <div className="alert alert-error text-sm" data-test="list-error">
          <span>{listError}</span>
          <button className="btn btn-sm" onClick={() => void loadVaults()} data-test="retry">
            Retry
          </button>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <p className="text-sm opacity-70">Biggest USDC vaults on Base</p>
        {(loading || (raw.length > 0 && !checks.isSuccess)) && (
          <span className="loading loading-spinner loading-sm" data-test="loading" />
        )}
        {!loading && raw.length > 0 && checks.isSuccess && vaults.length === 0 && !listError && (
          <p className="text-sm opacity-70">No verified USDC vaults found.</p>
        )}
        {!loading && raw.length === 0 && !listError && (
          <p className="text-sm opacity-70">No USDC vaults found.</p>
        )}
        {vaults.map((v) => (
          <button
            key={v.address}
            data-test="vault"
            data-address={v.address}
            onClick={() => {
              setPicked(v.address);
              setInput("");
              setMsg(null);
            }}
            className={`card bg-base-100 shadow text-left p-3 btn-effect ${
              vault === v.address ? "border-2 border-primary" : ""
            }`}
          >
            <span className="font-medium">{v.name}</span>
            <span className="text-sm opacity-80">
              Rate <b data-test="rate">{apyText(v.apy)}</b> APY · Size {usdText(v.usd)}
            </span>
          </button>
        ))}
      </div>

      {vault && pickedVault && (
        <div className="card bg-base-100 shadow p-4 flex flex-col gap-3">
          <p className="font-medium">{pickedVault.name}</p>
          <p>
            You have in this vault:{" "}
            <b data-test="position">
              {position.data === undefined ? "…" : `${show(posBig)} USDC`}
            </b>
          </p>

          <div className="flex gap-2">
            <input
              className="input input-bordered w-full"
              inputMode="decimal"
              placeholder="0.00"
              value={input}
              data-test="amount"
              onChange={(e) => setInput(e.target.value)}
            />
            <button
              className="btn"
              onClick={fillMax}
              disabled={busy || posBig <= 0n}
              data-test="max"
            >
              Max
            </button>
          </div>
          {invalidNumber && <p className="text-sm text-error">Enter a valid USDC amount.</p>}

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
              className="btn flex-1"
              onClick={withdraw}
              disabled={busy || !!withdrawProblem}
              data-test="withdraw"
            >
              Withdraw
            </button>
          </div>

          {(depositProblem || withdrawProblem) && input.trim() !== "" && (
            <p className="text-sm opacity-70">{depositProblem ?? withdrawProblem}</p>
          )}
        </div>
      )}

      <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

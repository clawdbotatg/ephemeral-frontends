"use client";

import { useEffect, useState } from "react";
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
import { useAccount, usePublicClient, useReadContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals

const vaultAbi = parseAbi([
  "function asset() view returns (address)",
  "function balanceOf(address owner) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares, uint256 assetsOut)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets, uint256 sharesOut)",
]);

type VaultItem = {
  address: Address;
  name: string;
  apy: number | null; // fraction: 0.0421 = 4.21%
  tvlUsd: number | null;
};

// Display-only formatting of a 6-decimal amount, always at least 4 decimals.
function fmt6(v: bigint, dp = 4): string {
  const s = formatUnits(v, 6);
  const [i, f = ""] = s.split(".");
  return `${i}.${f.padEnd(dp, "0")}`;
}

const rateText = (apy: number | null) => (apy == null ? "–" : `${(apy * 100).toFixed(2)}%`);

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const client = usePublicClient();

  const [vaults, setVaults] = useState<VaultItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [listErr, setListErr] = useState<string | null>(null);
  const [sel, setSel] = useState<Address | null>(null);

  const [amt, setAmt] = useState("");
  const [isMax, setIsMax] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Reads
  const usdcBal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const sharesQ = useReadContract({
    address: sel ?? undefined,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: address && sel ? [address] : undefined,
    query: { enabled: !!address && !!sel },
  });
  const shares = sharesQ.data;
  const positionQ = useReadContract({
    address: sel ?? undefined,
    abi: vaultAbi,
    functionName: "convertToAssets",
    args: [shares ?? 0n],
    query: { enabled: !!sel && shares !== undefined },
  });

  // Load the vault list from Morpho's API once on Base, then verify each vault's asset() is USDC.
  useEffect(() => {
    if (chainId !== 8453 || !client) return;
    let cancelled = false;
    setLoading(true);
    setListErr(null);
    (async () => {
      try {
        const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
        const res = await fetch("https://api.morpho.org/graphql", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query, variables: { c: [8453], a: [USDC.toLowerCase()], n: 25 } }),
        });
        const json = await res.json();
        const items: any[] = json?.data?.vaults?.items ?? [];
        const checked = await Promise.all(
          items.map(async (it): Promise<VaultItem | null> => {
            try {
              // Only eth_call a vault that actually has code on this chain.
              const code = await client.getBytecode({ address: it.address as Address });
              if (!code || code === "0x") return null;
              const asset = await client.readContract({
                address: it.address as Address,
                abi: vaultAbi,
                functionName: "asset",
              });
              if (asset !== USDC) return null;
              return {
                address: it.address as Address,
                name: it.name,
                apy: it.state?.netApy ?? null,
                tvlUsd: it.state?.totalAssetsUsd ?? null,
              };
            } catch {
              return null;
            }
          }),
        );
        const list = checked.filter((v): v is VaultItem => v !== null).slice(0, 6);
        if (cancelled) return;
        setVaults(list);
        setSel(prev => prev ?? list[0]?.address ?? null);
      } catch {
        if (!cancelled) setListErr("Could not load the vault list. Check your connection.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [chainId, client]);

  const have = usdcBal.data ?? 0n;
  const pos = positionQ.data ?? 0n;

  let amount = 0n;
  let amtErr: string | null = null;
  if (amt !== "") {
    try {
      amount = parseUnits(amt, 6); // string → bigint, no floats
    } catch {
      amtErr = "Enter a number.";
    }
  }

  const depositProblem = !sel
    ? "Pick a vault."
    : amtErr
      ? amtErr
      : amount <= 0n
        ? "Enter an amount."
        : amount > have
          ? "Not enough USDC."
          : null;
  const withdrawProblem = !sel
    ? "Pick a vault."
    : amtErr
      ? amtErr
      : amount <= 0n
        ? "Enter an amount."
        : amount > pos
          ? "More than your position."
          : null;

  async function refetchAll() {
    await Promise.all([usdcBal.refetch(), sharesQ.refetch(), positionQ.refetch()]);
  }

  function translateError(e: any): string {
    const m = e?.shortMessage ?? e?.message ?? "";
    return /reject|denied|cancel|User denied/i.test(m) ? "Cancelled." : (e?.shortMessage ?? "It failed.");
  }

  async function deposit() {
    if (!sel || !address || depositProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      await sendBatch([
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [sel, amount] }),
        },
        {
          to: sel,
          data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, address] }),
        },
      ]);
      setMsg({ ok: true, text: `Deposited ${amt} USDC.` });
      setAmt("");
      setIsMax(false);
      await refetchAll();
    } catch (e: any) {
      setMsg({ ok: false, text: translateError(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!sel || !address || withdrawProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      if (isMax || amount >= pos) {
        // Take everything: read the share balance just before sending, then redeem all shares.
        const sharesNow = await client!.readContract({
          address: sel,
          abi: vaultAbi,
          functionName: "balanceOf",
          args: [address],
        });
        await sendBatch([
          {
            to: sel,
            data: encodeFunctionData({
              abi: vaultAbi,
              functionName: "redeem",
              args: [sharesNow, address, address],
            }),
          },
        ]);
      } else {
        await sendBatch([
          {
            to: sel,
            data: encodeFunctionData({
              abi: vaultAbi,
              functionName: "withdraw",
              args: [amount, address, address],
            }),
          },
        ]);
      }
      setMsg({ ok: true, text: `Withdrew ${amt} USDC.` });
      setAmt("");
      setIsMax(false);
      await refetchAll();
    } catch (e: any) {
      setMsg({ ok: false, text: translateError(e) });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">This app works on Base.</p>;

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-4 p-4">
      <h1 className="text-xl font-bold">Earn interest on USDC — Morpho vaults</h1>

      <p>
        Wallet: <b data-test="wallet-balance">{fmt6(have)} USDC</b>
      </p>

      {listErr && (
        <div className="alert alert-error text-sm">
          <span>{listErr}</span>
        </div>
      )}

      <div className="card bg-base-100 shadow">
        <div className="card-body gap-2 p-4">
          <h2 className="text-sm font-semibold opacity-70">Biggest USDC vaults</h2>
          {loading && (
            <p className="opacity-70">
              <span className="loading loading-spinner loading-xs" /> Loading vaults…
            </p>
          )}
          {!loading && vaults.length === 0 && !listErr && <p className="opacity-70">No vaults found.</p>}
          {vaults.map(v => (
            <button
              key={v.address}
              data-test="vault"
              data-address={v.address}
              onClick={() => {
                setSel(v.address);
                setMsg(null);
              }}
              className={`btn btn-block justify-between ${sel === v.address ? "btn-primary" : "btn-ghost border border-base-300"}`}
            >
              <span className="truncate">{v.name}</span>
              <span className="flex shrink-0 flex-col items-end text-xs font-normal">
                <b data-test="rate">{rateText(v.apy)}</b>
                <span className="opacity-60">
                  {v.tvlUsd != null ? `TVL $${(v.tvlUsd / 1e6).toFixed(2)}M` : "TVL –"}
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>

      {sel && (
        <div className="card bg-base-100 shadow">
          <div className="card-body gap-3 p-4">
            <p>
              In this vault: <b data-test="position">{fmt6(pos)} USDC</b>
            </p>

            <div className="flex items-center gap-2">
              <input
                className="input input-bordered w-full"
                placeholder="0.00"
                inputMode="decimal"
                value={amt}
                onChange={e => {
                  setAmt(e.target.value);
                  setIsMax(false);
                }}
                data-test="amount"
              />
              <button
                className="btn btn-outline"
                data-test="max"
                disabled={pos <= 0n}
                onClick={() => {
                  setAmt(fmt6(pos, 6));
                  setIsMax(true);
                }}
              >
                Max
              </button>
            </div>

            {(amt !== "" || (depositProblem && sel)) && (depositProblem || withdrawProblem) && (
              <p className="text-sm opacity-70">{depositProblem ?? withdrawProblem}</p>
            )}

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
          </div>
        </div>
      )}

      <div data-test="result" className={msg && !msg.ok ? "text-error" : msg ? "text-success" : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

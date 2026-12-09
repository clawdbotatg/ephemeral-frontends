"use client";

import { useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseAbi,
  parseUnits,
} from "viem";
import { useAccount, usePublicClient, useReadContract, useWriteContract } from "wagmi";
```

```tsx
<<<<<<< SEARCH
  const publicClient = usePublicClient();
  const writeTx = useTransactor();
=======
  const publicClient = usePublicClient();
  const writeTx = useTransactor();
  const { writeContractAsync } = useWriteContract();
```

```tsx
<<<<<<< SEARCH
      if (row.kind === "aave") {
        await writeTx(() =>
          writeContractAsyncSafe({ address: AAVE_POOL, functionName: "withdraw", abi: poolAbi, args: [USDC, maxUint256, address] }),
        );
      } else if (row.kind === "compound") {
        await writeTx(() =>
          writeContractAsyncSafe({ address: COMET, functionName: "withdraw", abi: cometAbi, args: [USDC, maxUint256] }),
        );
      } else {
        const v = row.id as Address;
        const shares = vaultShares.data ?? 0n;
        if (amount >= has || shares === 0n) {
          // take everything: redeem the whole share balance, leaves nothing behind
          await writeTx(() =>
            writeContractAsyncSafe({ address: v, functionName: "redeem", abi: vaultAbi, args: [shares, address, address] }),
          );
        } else {
          await writeTx(() =>
            writeContractAsyncSafe({ address: v, functionName: "withdraw", abi: vaultAbi, args: [amount, address, address] }),
          );
        }
      }
=======
      if (row.kind === "aave") {
        await writeTx(() =>
          writeContractAsync({ address: AAVE_POOL, abi: poolAbi, functionName: "withdraw", args: [USDC, maxUint256, address] }),
        );
      } else if (row.kind === "compound") {
        await writeTx(() =>
          writeContractAsync({ address: COMET, abi: cometAbi, functionName: "withdraw", args: [USDC, maxUint256] }),
        );
      } else {
        const v = row.id as Address;
        const shares = vaultShares.data ?? 0n;
        if (amount >= has || shares === 0n) {
          // take everything: redeem the whole share balance, leaves nothing behind
          await writeTx(() =>
            writeContractAsync({ address: v, abi: vaultAbi, functionName: "redeem", args: [shares, address, address] }),
          );
        } else {
          await writeTx(() =>
            writeContractAsync({ address: v, abi: vaultAbi, functionName: "withdraw", args: [amount, address, address] }),
          );
        }
      }
import { useTransactor } from "~~/hooks/scaffold-eth";
import { sendBatch } from "~~/utils/safeBatch";

/* ---------- Base, chain 8453 ---------- */
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const AAVE_POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AA_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB";
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F";
const DECIMALS = 6;

const poolAbi = parseAbi([
  "function getReserveData(address) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))",
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to)",
]);

const cometAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function getUtilization() view returns (uint256)",
  "function getSupplyRate(uint256) view returns (uint256)",
  "function supply(address asset, uint256 amount)",
  "function withdraw(address asset, uint256 amount)",
]);

const vaultAbi = parseAbi([
  "function asset() view returns (address)",
  "function balanceOf(address) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function deposit(uint256 assets, address receiver) returns (uint256)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256,uint256)",
]);

type Kind = "aave" | "compound" | "morpho";
type Vault = { address: Address; name: string; apy: number | null };
type Row = { id: string; name: string; apy: number | null; kind: Kind };

const pct = (apy: number | null) => (apy === null || !isFinite(apy) ? "—" : `${(apy * 100).toFixed(2)}%`);

function parseAmt(s: string): bigint | null {
  const t = s.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(t)) return null;
  try {
    return parseUnits(t, DECIMALS);
  } catch {
    return null;
  }
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();
  const writeTx = useTransactor();

  const [vaults, setVaults] = useState<Vault[]>([]);
  const [vaultsLoading, setVaultsLoading] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const enabled = !!address && chainId === 8453;

  /* ---------- wallet USDC ---------- */
  const walletBal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled },
  });

  /* ---------- Aave ---------- */
  const aaveReserve = useReadContract({
    address: AAVE_POOL,
    abi: poolAbi,
    functionName: "getReserveData",
    args: [USDC],
    query: { enabled },
  });
  const aavePos = useReadContract({
    address: AA_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled },
  });

  /* ---------- Compound ---------- */
  const compUtil = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "getUtilization",
    query: { enabled },
  });
  const compRate = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "getSupplyRate",
    args: [compUtil.data ?? 0n],
    query: { enabled: enabled && compUtil.data !== undefined },
  });
  const compPos = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled },
  });

  /* ---------- Morpho vaults: list from the API, verified on chain ---------- */
  useEffect(() => {
    if (!enabled || !publicClient) return;
    let alive = true;
    setVaultsLoading(true);
    (async () => {
      try {
        const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
        const res = await fetch("https://api.morpho.org/graphql", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }),
        });
        const items: any[] = (await res.json())?.data?.vaults?.items ?? [];
        const checked = await Promise.all(
          items.map(async (it): Promise<Vault | null> => {
            try {
              const asset = (await publicClient.readContract({
                address: it.address as Address,
                abi: vaultAbi,
                functionName: "asset",
              })) as Address;
              if (typeof asset !== "string" || asset.toLowerCase() !== USDC.toLowerCase()) return null;
              const apy = it?.state?.netApy;
              return {
                address: it.address as Address,
                name: typeof it.name === "string" && it.name ? it.name : "Morpho Vault",
                apy: typeof apy === "number" ? apy : null,
              };
            } catch {
              return null;
            }
          }),
        );
        if (alive) setVaults(checked.filter((v): v is Vault => v !== null));
      } catch {
        if (alive) setVaults([]);
      } finally {
        if (alive) setVaultsLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [enabled, publicClient]);

  /* ---------- picked vault reads ---------- */
  const pickedVault = useMemo(() => vaults.find(v => v.address.toLowerCase() === (selected ?? "").toLowerCase()) ?? null, [vaults, selected]);
  const isVault = pickedVault !== null;

  const vaultShares = useReadContract({
    address: pickedVault?.address,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: enabled && isVault },
  });
  const vaultAssets = useReadContract({
    address: pickedVault?.address,
    abi: vaultAbi,
    functionName: "convertToAssets",
    args: [vaultShares.data ?? 0n],
    query: { enabled: enabled && isVault && vaultShares.data !== undefined },
  });

  /* ---------- rows, best rate first ---------- */
  const aaveApy = aaveReserve.data ? Number(aaveReserve.data[2]) / 1e27 : null;
  const compApy = compRate.data ? (Number(compRate.data) / 1e18) * 31_536_000 : null;

  const rows: Row[] = useMemo(() => {
    const list: Row[] = [
      { id: "aave", name: "Aave v3 · USDC", apy: aaveApy, kind: "aave" },
      { id: "compound", name: "Compound v3 · USDC", apy: compApy, kind: "compound" },
      ...vaults.map(v => ({ id: v.address.toLowerCase(), name: v.name, apy: v.apy, kind: "morpho" as Kind })),
    ];
    return list.sort((a, b) => (b.apy ?? -1) - (a.apy ?? -1));
  }, [aaveApy, compApy, vaults]);

  useEffect(() => {
    if (!selected && rows.length) setSelected(rows[0].id);
  }, [rows, selected]);

  const row = rows.find(r => r.id === selected) ?? null;

  /* ---------- position of the picked place ---------- */
  const position: bigint | undefined = isVault
    ? vaultAssets.data
    : row?.kind === "aave"
      ? aavePos.data
      : row?.kind === "compound"
        ? compPos.data
        : undefined;

  const have = walletBal.data ?? 0n;
  const amount = parseAmt(amt);
  const has = position ?? 0n;

  const depositProblem = !row
    ? "Pick a place."
    : amount === null
      ? amt.trim()
        ? "Enter a whole-coin amount (up to 6 decimals)."
        : null
      : amount <= 0n
        ? "Enter an amount."
        : amount > have
          ? "Not enough USDC in the wallet."
          : null;

  const withdrawProblem = !row
    ? "Pick a place."
    : amount === null
      ? amt.trim()
        ? "Enter a whole-coin amount (up to 6 decimals)."
        : null
      : amount <= 0n
        ? "Enter an amount."
        : amount > has
          ? "More than you have there."
          : null;

  async function refreshAll() {
    await Promise.allSettled([
      walletBal.refetch(),
      aavePos.refetch(),
      aaveReserve.refetch(),
      compPos.refetch(),
      compUtil.refetch(),
      compRate.refetch(),
      vaultShares.refetch(),
      vaultAssets.refetch(),
    ]);
  }

  function fail(e: unknown) {
    const m = e instanceof Error ? e.message : String(e ?? "");
    const short = (e as any)?.shortMessage;
    setMsg({ ok: false, text: /reject|denied|cancel|user denied/i.test(m) ? "Cancelled." : (short ?? "The transaction failed.") });
  }

  async function deposit() {
    if (!row || !address || amount === null) return;
    setBusy(true);
    setMsg(null);
    try {
      if (row.kind === "aave") {
        await sendBatch([
          { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [AAVE_POOL, amount] }) },
          { to: AAVE_POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [USDC, amount, address, 0] }) },
        ]);
      } else if (row.kind === "compound") {
        await sendBatch([
          { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [COMET, amount] }) },
          { to: COMET, data: encodeFunctionData({ abi: cometAbi, functionName: "supply", args: [USDC, amount] }) },
        ]);
      } else {
        const v = row.id as Address;
        await sendBatch([
          { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [v, amount] }) },
          { to: v, data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, address] }) },
        ]);
      }
      setMsg({ ok: true, text: `Deposited ${amt.trim()} USDC.` });
      setAmt("");
      await refreshAll();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!row || !address || amount === null) return;
    setBusy(true);
    setMsg(null);
    try {
      if (row.kind === "aave") {
        await writeTx(() =>
          writeContractAsyncSafe({ address: AAVE_POOL, functionName: "withdraw", abi: poolAbi, args: [USDC, maxUint256, address] }),
        );
      } else if (row.kind === "compound") {
        await writeTx(() =>
          writeContractAsyncSafe({ address: COMET, functionName: "withdraw", abi: cometAbi, args: [USDC, maxUint256] }),
        );
      } else {
        const v = row.id as Address;
        const shares = vaultShares.data ?? 0n;
        if (amount >= has || shares === 0n) {
          // take everything: redeem the whole share balance, leaves nothing behind
          await writeTx(() =>
            writeContractAsyncSafe({ address: v, functionName: "redeem", abi: vaultAbi, args: [shares, address, address] }),
          );
        } else {
          await writeTx(() =>
            writeContractAsyncSafe({ address: v, functionName: "withdraw", abi: vaultAbi, args: [amount, address, address] }),
          );
        }
      }
      setMsg({ ok: true, text: `Withdrew ${amt.trim()} USDC.` });
      setAmt("");
      await refreshAll();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  // small wrapper so the two withdraw shapes share one call site
  async function writeContractAsyncSafe(c: { address: Address; functionName: string; abi: any; args: any[] }) {
    const { writeContractAsync } = await import("wagmi").then(m => ({ writeContractAsync: m.writeContractAsync as any }));
    return (writeContractAsync as any)({ ...c, chainId: chainId ?? 8453 } as any);
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">This app works on Base.</p>;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4">
      <div className="card bg-base-100 shadow">
        <div className="card-body p-4">
          <p className="text-sm opacity-70">Wallet USDC</p>
          <b className="text-2xl" data-test="wallet-balance">
            {formatUnits(have, DECIMALS)} USDC
          </b>
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body p-4">
          <h2 className="card-title text-base">Best USDC rates today</h2>
          {vaultsLoading && (
            <p className="text-sm opacity-70">
              <span className="loading loading-spinner loading-xs" /> Loading vaults…
            </p>
          )}
          <ul className="flex flex-col gap-2" data-test="sources">
            {rows.map(r => {
              const picked = r.id === selected;
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    data-test="source"
                    data-id={r.id}
                    onClick={() => {
                      setSelected(r.id);
                      setMsg(null);
                    }}
                    className={`btn btn-block justify-between ${picked ? "btn-primary" : "btn-ghost border border-base-300"}`}
                  >
                    <span className="truncate">{r.name}</span>
                    <span className="font-mono">{pct(r.apy)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body p-4 gap-3">
          <h2 className="card-title text-base">{row ? row.name : "Pick a place"}</h2>

          <div>
            <p className="text-sm opacity-70">Deposited here</p>
            <b className="text-xl" data-test="position">
              {position === undefined ? "…" : `${formatUnits(position, DECIMALS)} USDC`}
            </b>
          </div>

          <div className="flex items-end gap-2">
            <div className="flex-1">
              <label className="text-sm opacity-70" htmlFor="amount">
                Amount (USDC)
              </label>
              <input
                id="amount"
                className="input input-bordered w-full"
                placeholder="0.00"
                inputMode="decimal"
                value={amt}
                onChange={e => setAmt(e.target.value)}
                data-test="amount"
              />
            </div>
            <button
              type="button"
              className="btn"
              data-test="max"
              disabled={position === undefined || position === 0n || busy}
              onClick={() => setAmt(position === undefined ? "" : formatUnits(position, DECIMALS))}
            >
              Max
            </button>
          </div>

          <div className="flex gap-2">
            <button type="button" className="btn btn-primary flex-1" onClick={deposit} disabled={busy || !!depositProblem} data-test="deposit">
              {busy ? "Sign in your wallet…" : "Deposit"}
            </button>
            <button type="button" className="btn flex-1" onClick={withdraw} disabled={busy || !!withdrawProblem} data-test="withdraw">
              Withdraw
            </button>
          </div>

          {(amt.trim() || depositProblem === "Pick a place.") && depositProblem && <p className="text-sm text-error">{depositProblem}</p>}
          {!depositProblem && withdrawProblem && <p className="text-sm opacity-70">{withdrawProblem}</p>}

          <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
            {msg?.text}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Home;

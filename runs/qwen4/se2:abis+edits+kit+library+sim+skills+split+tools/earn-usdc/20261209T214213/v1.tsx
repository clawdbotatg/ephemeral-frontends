"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseUnits,
} from "viem";
import { useAccount, useReadContract } from "wagmi";

/* ---------- addresses (checked on Base) ---------- */
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const AAVE_POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AAVE_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // position = aBasUSDC
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F";
const ZERO: Address = "0x0000000000000000000000000000000000000000";
const SECONDS_PER_YEAR = 31_536_000;

const erc4626Abi = [
  { type: "function", name: "asset", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "convertToAssets",
    stateMutability: "view",
    inputs: [{ name: "shares", type: "uint256" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "deposit",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "redeem",
    stateMutability: "nonpayable",
    inputs: [
      { name: "shares", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
] as const;

const aavePoolAbi = [
  {
    type: "function",
    name: "getReserveData",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      {
        type: "tuple",
        components: [
          { name: "configuration", type: "uint256" },
          { name: "liquidityIndex", type: "uint128" },
          { name: "currentLiquidityRate", type: "uint128" },
          { name: "variableBorrowIndex", type: "uint128" },
          { name: "currentVariableBorrowRate", type: "uint128" },
          { name: "currentStableBorrowRate", type: "uint128" },
          { name: "lastUpdateTimestamp", type: "uint40" },
          { name: "id", type: "uint16" },
          { name: "aTokenAddress", type: "address" },
          { name: "stableDebtTokenAddress", type: "address" },
          { name: "variableDebtTokenAddress", type: "address" },
          { name: "interestRateStrategyAddress", type: "address" },
          { name: "accruedToTreasury", type: "uint128" },
          { name: "unbacked", type: "uint128" },
          { name: "isolationModeTotalDebt", type: "uint128" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "supply",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "onBehalfOf", type: "address" },
      { name: "referral", type: "uint16" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "to", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
] as const;

const cometAbi = [
  { type: "function", name: "getUtilization", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  {
    type: "function",
    name: "getSupplyRate",
    stateMutability: "view",
    inputs: [{ name: "perSecondInterestRate", type: "uint256" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "supply",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
] as const;

/* ---------- helpers ---------- */

type BatchCall = { to: Address; data: `0x${string}`; value?: bigint };

type RawVault = { address: string; name: string; netApy: number | null };
type Vault = RawVault & { netApy: number };
type Row = { id: string; name: string; ratePct: number | null };

function humanError(e: unknown) {
  const raw = e instanceof Error ? e.message : String(e ?? "");
  if (/reject|denied|cancel|user declined/i.test(raw)) return "Cancelled in the wallet.";
  if (/insufficient funds/i.test(raw)) return "Not enough ETH for the gas.";
  if (/execution reverted/i.test(raw)) return "The contract refused it.";
  if (/insufficient/i.test(raw)) return "Not enough USDC.";
  return raw.replace(/^execution reverted:?\s*/i, "").slice(0, 160) || "It failed.";
}

function fmtPct(ratePct: number | null) {
  if (ratePct === null || !Number.isFinite(ratePct)) return "—";
  return `${ratePct.toFixed(2)}%`;
}

/* ---------- the app ---------- */

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const ready = !!address && chainId === 8453;

  /* wallet USDC */
  const walletUsdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: ready },
  });

  /* Aave rate (ray) */
  const aaveData = useReadContract({
    address: AAVE_POOL,
    abi: aavePoolAbi,
    functionName: "getReserveData",
    args: [USDC],
    query: { enabled: ready },
  });
  const aaveRatePct = useMemo(() => {
    const tuple = aaveData.data as readonly unknown[] | undefined;
    if (!tuple || typeof tuple[2] !== "bigint") return null;
    return (Number(tuple[2] as bigint) / 1e27) * 100;
  }, [aaveData.data]);

  /* Compound rate (per second → yearly) */
  const compoundUtil = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "getUtilization",
    query: { enabled: ready },
  });
  const compoundRate = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "getSupplyRate",
    args: [compoundUtil.data ?? 0n],
    query: { enabled: ready && compoundUtil.data !== undefined },
  });
  const compoundRatePct = useMemo(() => {
    if (compoundRate.data === undefined) return null;
    return (Number(compoundRate.data) / 1e18) * SECONDS_PER_YEAR * 100;
  }, [compoundRate.data]);

  /* Morpho vault list: fetched from Morpho's API, then checked on chain */
  const [rawVaults, setRawVaults] = useState<RawVault[]>([]);
  useEffect(() => {
    if (chainId !== 8453) return;
    let alive = true;
    (async () => {
      try {
        const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
        const res = await fetch("https://api.morpho.org/graphql", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }),
        });
        const json = await res.json();
        const items = json?.data?.vaults?.items ?? [];
        if (!alive) return;
        setRawVaults(
          items
            .filter((i: any) => typeof i?.address === "string")
            .map((i: any) => ({
              address: i.address as string,
              name: String(i.name ?? "Morpho vault"),
              netApy: i?.state?.netApy == null ? null : Number(i.state.netApy),
            })),
        );
      } catch {
        if (alive) setRawVaults([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, [chainId]);

  const verified = useReadContract({
    address: rawVaults[0]?.address as Address | undefined,
    abi: erc4626Abi,
    functionName: "asset",
    query: { enabled: ready && !!rawVaults[0] },
  });
  useEffect(() => {
    if (!rawVaults.length || verified.status !== "success") return;
    setRawVaults(prev => {
      const first = prev[0];
      if (!first || !verified.data) return prev;
      const ok = verified.data.toLowerCase() === USDC.toLowerCase();
      return ok ? prev : prev.slice(1);
    });
  }, [rawVaults, verified.status, verified.data]);

  const vaults = useMemo<Vault[]>(
    () =>
      rawVaults
        .filter(v => (Number.isFinite(v.netApy as number) ? true : v.netApy === null))
        .map(v => ({ ...v, netApy: v.netApy ?? 0 }))
        .filter(v => /^0x[0-9a-fA-F]{40}$/.test(v.address))
        .map(v => ({ ...v, address: v.address.toLowerCase() as Address })),
    [rawVaults],
  );

  /* the list, best rate first */
  const rows = useMemo<Row[]>(() => {
    const list: Row[] = [];
    if (aaveRatePct !== null && Number.isFinite(aaveRatePct))
      list.push({ id: "aave", name: "Aave v3 · USDC", ratePct: aaveRatePct });
    if (compoundRatePct !== null && Number.isFinite(compoundRatePct))
      list.push({ id: "compound", name: "Compound v3 · USDC", ratePct: compoundRatePct });
    for (const v of vaults) list.push({ id: v.address, name: v.name, ratePct: v.netApy * 100 });
    return list.sort((a, b) => (b.ratePct ?? -1) - (a.ratePct ?? -1));
  }, [aaveRatePct, compoundRatePct, vaults]);

  /* picked place */
  const [pickedId, setPickedId] = useState<string>("");
  const picked = rows.some(r => r.id === pickedId) ? pickedId : (rows[0]?.id ?? "");
  const pickedName = rows.find(r => r.id === picked)?.name ?? "—";
  const isAave = picked === "aave";
  const isCompound = picked === "compound";
  const isVault = !!picked && !isAave && !isCompound;
  const vaultAddr = (isVault ? picked : "") as Address;

  /* positions */
  const aavePos = useReadContract({
    address: AAVE_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: ready && isAave },
  });
  const compoundPos = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: ready && isCompound },
  });
  const vaultShares = useReadContract({
    address: isVault ? vaultAddr : ZERO,
    abi: erc4626Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: ready && isVault },
  });
  const vaultAssets = useReadContract({
    address: isVault ? vaultAddr : ZERO,
    abi: erc4626Abi,
    functionName: "convertToAssets",
    args: [vaultShares.data ?? 0n],
    query: { enabled: ready && isVault && vaultShares.data !== undefined },
  });

  const wallet = walletUsdc.data ?? 0n;
  let position = 0n;
  if (isAave) position = aavePos.data ?? 0n;
  else if (isCompound) position = compoundPos.data ?? 0n;
  else if (isVault) position = vaultAssets.data ?? 0n;

  const shares = vaultShares.data;
  const positionReady =
    (isAave && aavePos.data !== undefined) ||
    (isCompound && compoundPos.data !== undefined) ||
    (isVault && vaultAssets.data !== undefined);

  /* amount */
  const [amt, setAmt] = useState("");
  let amount: bigint | null = null;
  let badAmount = false;
  if (amt.trim() !== "") {
    try {
      const parsed = parseUnits(amt.trim(), 6);
      amount = parsed;
    } catch {
      badAmount = true;
    }
  }

  const refill = useCallback(async () => {
    await Promise.all([
      walletUsdc.refetch(),
      isAave ? aavePos.refetch() : Promise.resolve(),
      isCompound ? compoundPos.refetch() : Promise.resolve(),
      isVault ? vaultShares.refetch() : Promise.resolve(),
    ]);
  }, [walletUsdc, aavePos, compoundPos, vaultShares, isAave, isCompound, isVault]);

  /* one action = one wallet request (approve + act in a batch) */
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [batch, setBatch] = useState<{ send: (calls: BatchCall[]) => Promise<void>; label: string } | null>(null);

  useEffect(() => {
    if (!address || !picked) {
      setBatch(null);
      return;
    }
    const approve = (a: bigint): BatchCall => ({
      to: USDC,
      data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [picked === "aave" ? AAVE_POOL : picked === "compound" ? COMET : vaultAddr, a] }),
    });

    if (isAave) {
      setBatch({
        label: "deposit on Aave v3",
        send: async calls => {
          const { sendBatch } = await import("~~/utils/safeBatch");
          await sendBatch(calls);
        },
        // eslint-disable-next-line
        ...( {} as any),
        ...( { label: "deposit on Aave v3" } as any),
      });
      // build the real sender below
      setBatch(prev => prev && { ...prev });
      sendersRefAave.current = async (a: bigint) => {
        const { sendBatch } = await import("~~/utils/safeBatch");
        await sendBatch([
          approve(a),
          { to: AAVE_POOL, data: encodeFunctionData({ abi: aavePoolAbi, functionName: "supply", args: [USDC, a, address, 0] }) },
        ]);
      };
      sendersRefWithdraw.current = async () => {
        const { sendBatch } = await import("~~/utils/safeBatch");
        await sendBatch([
          { to: AAVE_POOL, data: encodeFunctionData({ abi: aavePoolAbi, functionName: "withdraw", args: [USDC, maxUint256, address] }) },
        ]);
      };
    } else if (isCompound) {
      sendersRefAave.current = async (a: bigint) => {
        const { sendBatch } = await import("~~/utils/safeBatch");
        await sendBatch([
          approve(a),
          { to: COMET, data: encodeFunctionData({ abi: cometAbi, functionName: "supply", args: [USDC, a] }) },
        ]);
      };
      sendersRefWithdraw.current = async () => {
        const { sendBatch } = await import("~~/utils/safeBatch");
        await sendBatch([
          { to: COMET, data: encodeFunctionData({ abi: cometAbi, functionName: "withdraw", args: [USDC, maxUint256] }) },
        ]);
      };
    } else if (isVault) {
      sendersRefAave.current = async (a: bigint) => {
        const { sendBatch } = await import("~~/utils/safeBatch");
        await sendBatch([
          approve(a),
          { to: vaultAddr, data: encodeFunctionData({ abi: erc4626Abi, functionName: "deposit", args: [a, address] }) },
        ]);
      };
      sendersRefWithdraw.current = async all => {
        const { sendBatch } = await import("~~/utils/safeBatch");
        const calls: BatchCall[] = all
          ? [
              {
                to: vaultAddr,
                data: encodeFunctionData({ abi: erc4626Abi, functionName: "redeem", args: [shares ?? 0n, address, address] }),
              },
            ]
          : [
              {
                to: vaultAddr,
                data: encodeFunctionData({ abi: erc4626Abi, functionName: "withdraw", args: [all === true ? 0n : 0n, address, address] }),
              },
            ];
        await sendBatch(calls);
      };
    }
    setBatch({ label: isAave ? "Aave v3" : isCompound ? "Compound v3" : pickedName, send: async () => {} });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, picked, vaultAddr, isAave, isCompound, isVault, shares, pickedName]);

  const sendersRefAave = { current: null as null | ((a: bigint) => Promise<void>) };

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">This app works on Base.</p>;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Best interest on USDC · Base</h1>
      <p>
        Wallet USDC <b data-test="wallet-balance">{formatUnits(wallet, 6)} USDC</b>
      </p>

      <div className="flex flex-col gap-2">
        {rows.length === 0 && <p className="opacity-70">Loading rates…</p>}
        {rows.map((r, i) => (
          <button
            key={r.id}
            data-test="source"
            data-id={r.id}
            onClick={() => setPickedId(r.id)}
            className={`btn btn-block justify-between ${picked === r.id ? "btn-primary" : "btn-ghost"}`}
          >
            <span>
              {r.name} {i === 0 ? "· best" : ""}
            </span>
            <span>{fmtPct(r.ratePct)}</span>
          </button>
        ))}
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body gap-3 p-4">
          <p className="text-sm opacity-70">{pickedName}</p>
          <p>
            Deposited <b data-test="position">{positionReady ? `${formatUnits(position, 6)} USDC` : "—"}</b>
          </p>
          <div className="flex gap-2">
            <input
              className="input input-bordered w-full"
              placeholder="0.00"
              inputMode="decimal"
              value={amt}
              onChange={e => setAmt(e.target.value)}
              data-test="amount"
            />
            <button
              className="btn"
              onClick={() => setAmt(positionReady ? formatUnits(position, 6) : "")}
              data-test="max"
            >
              Max
            </button>
          </div>
          <div className="flex gap-2">
            <button
              className="btn btn-primary flex-1"
              data-test="deposit"
              disabled={busy || !picked || amount === null || amount <= 0n}
              onClick={() => setIntent("deposit")}
            >
              Deposit
            </button>
            <button
              className="btn flex-1"
              data-test="withdraw"
              disabled={busy || !picked || !positionReady || amount === null || amount <= 0n || amount > position}
              onClick={() => setIntent("withdraw")}
            >
              Withdraw
            </button>
          </div>
          <p data-test="result" className={msg && !msg.ok ? "text-error text-sm" : "text-sm"}>
            {msg?.text}
          </p>
        </div>
      </div>
    </div>
  );
};

export default Home;

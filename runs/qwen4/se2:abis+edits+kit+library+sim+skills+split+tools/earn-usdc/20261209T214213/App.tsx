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

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base USDC, 6 decimals
const AAVE_POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AAVE_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aBasUSDC = the position
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F"; // Compound v3 USDC
const ZERO: Address = "0x0000000000000000000000000000000000000000";
const SECONDS_PER_YEAR = 31_536_000;

const erc4626Abi = [
  { type: "function", name: "asset", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "convertToAssets", stateMutability: "view", inputs: [{ name: "shares", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "deposit", stateMutability: "nonpayable", inputs: [{ name: "assets", type: "uint256" }, { name: "receiver", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "assets", type: "uint256" }, { name: "receiver", type: "address" }, { name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "redeem", stateMutability: "nonpayable", inputs: [{ name: "shares", type: "uint256" }, { name: "receiver", type: "address" }, { name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

const aavePoolAbi = [
  {
    type: "function", name: "getReserveData", stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [{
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
    }],
  },
  { type: "function", name: "supply", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "onBehalfOf", type: "address" }, { name: "referral", type: "uint16" }], outputs: [] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "to", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

const cometAbi = [
  { type: "function", name: "getUtilization", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "getSupplyRate", stateMutability: "view", inputs: [{ name: "perSecondInterestRate", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "supply", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
] as const;

type RawVault = { address: Address; name: string; netApy: number | null };
type Vault = RawVault & { netApy: number };
type Row = { id: string; name: string; ratePct: number | null };

function humanError(e: unknown) {
  const raw = e instanceof Error ? e.message : String(e ?? "");
  if (/reject|denied|cancel|declin/i.test(raw)) return "Cancelled in the wallet.";
  if (/insufficient funds/i.test(raw)) return "Not enough ETH for gas.";
  if (/execution reverted/i.test(raw)) return "The contract refused it.";
  return raw.replace(/^execution reverted:?\s*/i, "").slice(0, 160) || "It failed.";
}

function pct(v: number | null) {
  return v === null || !Number.isFinite(v) ? "—" : `${v.toFixed(2)}%`;
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const ready = !!address && chainId === 8453;

  /* ---- wallet USDC ---- */
  const walletUsdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: ready },
  });

  /* ---- Aave rate ---- */
  const aaveData = useReadContract({
    address: AAVE_POOL,
    abi: aavePoolAbi,
    functionName: "getReserveData",
    args: [USDC],
    query: { enabled: ready },
  });
  const aaveRatePct = useMemo(() => {
    const d = aaveData.data as { currentLiquidityRate?: bigint } | readonly unknown[] | undefined;
    const rate = d && typeof (d as any).currentLiquidityRate === "bigint" ? (d as any).currentLiquidityRate : Array.isArray(d) ? (d[2] as bigint) : undefined;
    if (typeof rate !== "bigint") return null;
    return (Number(rate) / 1e27) * 100;
  }, [aaveData.data]);

  /* ---- Compound rate ---- */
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

  /* ---- Morpho vaults: API list, each address checked on chain via asset() ---- */
  const [queue, setQueue] = useState<RawVault[]>([]);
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
        const items: any[] = json?.data?.vaults?.items ?? [];
        if (!alive) return;
        setQueue(
          items
            .filter(i => /^0x[0-9a-fA-F]{40}$/.test(String(i?.address ?? "")))
            .map(i => ({
              address: String(i.address).toLowerCase() as Address,
              name: String(i.name ?? "Morpho vault"),
              netApy: i?.state?.netApy == null ? null : Number(i.state.netApy),
            })),
        );
      } catch {
        if (alive) setQueue([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, [chainId]);

  const [idx, setIdx] = useState(0);
  const [approved, setApproved] = useState<RawVault[]>([]);
  const checked = useReadContract({
    address: queue[idx]?.address ?? ZERO,
    abi: erc4626Abi,
    functionName: "asset",
    query: { enabled: ready && idx < queue.length },
  });
  // Walk the API list: keep a vault only if its on-chain asset() is USDC; skip ones that revert.
  useEffect(() => {
    if (!ready || idx >= queue.length) return;
    const v = queue[idx];
    if (checked.status === "success" && checked.data) {
      if (checked.data.toLowerCase() === USDC.toLowerCase())
        setApproved(prev => (prev.some(p => p.address === v.address) ? prev : [...prev, v]));
      setIdx(i => i + 1);
    } else if (checked.status === "error") {
      setIdx(i => i + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, idx, queue.length, checked.status, checked.data]);

  const vaults = useMemo<Vault[]>(
    () => approved.map(v => ({ ...v, netApy: v.netApy ?? 0 })),
    [approved],
  );

  const rows = useMemo<Row[]>(() => {
    const list: Row[] = [];
    if (aaveRatePct !== null) list.push({ id: "aave", name: "Aave v3 · USDC", ratePct: aaveRatePct });
    if (compoundRatePct !== null) list.push({ id: "compound", name: "Compound v3 · USDC", ratePct: compoundRatePct });
    for (const v of vaults) list.push({ id: v.address, name: v.name, ratePct: v.netApy * 100 });
    return list.sort((a, b) => (b.ratePct ?? -1) - (a.ratePct ?? -1));
  }, [aaveRatePct, compoundRatePct, vaults]);

  /* ---- picked place ---- */
  const [pickedId, setPickedId] = useState<string>("");
  const picked = rows.some(r => r.id === pickedId) ? pickedId : (rows[0]?.id ?? "");
  const pickedName = rows.find(r => r.id === picked)?.name ?? "—";
  const isAave = picked === "aave";
  const isCompound = picked === "compound";
  const isVault = !!picked && !isAave && !isCompound;
  const vaultAddr = (isVault ? picked : ZERO) as Address;

  /* ---- positions ---- */
  const aavePos = useReadContract({
    address: AAVE_USDC, abi: erc20Abi, functionName: "balanceOf",
    args: address ? [address] : undefined, query: { enabled: ready && isAave },
  });
  const compoundPos = useReadContract({
    address: COMET, abi: cometAbi, functionName: "balanceOf",
    args: address ? [address] : undefined, query: { enabled: ready && isCompound },
  });
  const vaultShares = useReadContract({
    address: vaultAddr, abi: erc4626Abi, functionName: "balanceOf",
    args: address ? [address] : undefined, query: { enabled: ready && isVault },
  });
  const vaultAssets = useReadContract({
    address: vaultAddr, abi: erc4626Abi, functionName: "convertToAssets",
    args: [vaultShares.data ?? 0n], query: { enabled: ready && isVault && vaultShares.data !== undefined },
  });

  const wallet = walletUsdc.data ?? 0n;
  let position = 0n;
  let positionReady = false;
  if (isAave && aavePos.data !== undefined) { position = aavePos.data; positionReady = true; }
  else if (isCompound && compoundPos.data !== undefined) { position = compoundPos.data; positionReady = true; }
  else if (isVault && vaultAssets.data !== undefined) { position = vaultAssets.data; positionReady = true; }

  /* ---- amount (string in, bigint out; no floats) ---- */
  const [amt, setAmt] = useState("");
  let amount: bigint | null = null;
  let amountError: string | null = null;
  if (amt.trim() !== "") {
    try {
      amount = parseUnits(amt.trim(), 6);
    } catch {
      amountError = "Enter a number like 1.5";
    }
  }

  /* ---- send: approve + act in one batch, one signature ---- */
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const run = useCallback(
    async (kind: "deposit" | "withdraw") => {
      if (!address || !picked) return;
      setBusy(true);
      setMsg(null);
      try {
        const { sendBatch } = await import("~~/utils/safeBatch");
        const target: Address = isAave ? AAVE_POOL : isCompound ? COMET : vaultAddr;

        if (kind === "deposit") {
          if (amount === null || amount <= 0n) return;
          await sendBatch([
            { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [target, amount] }) },
            isAave
              ? { to: AAVE_POOL, data: encodeFunctionData({ abi: aavePoolAbi, functionName: "supply", args: [USDC, amount, address, 0] }) }
              : isCompound
                ? { to: COMET, data: encodeFunctionData({ abi: cometAbi, functionName: "supply", args: [USDC, amount] }) }
                : { to: vaultAddr, data: encodeFunctionData({ abi: erc4626Abi, functionName: "deposit", args: [amount, address] }) },
          ]);
          setMsg({ ok: true, text: `Deposited ${formatUnits(amount, 6)} USDC on ${pickedName}.` });
        } else {
          if (amount === null || amount <= 0n) return;
          const takeAll = amount >= position;
          const calls = isVault && !takeAll
            ? [
                { to: vaultAddr, data: encodeFunctionData({ abi: erc4626Abi, functionName: "withdraw" as const, args: [amount, address, address] }) },
              ]
            : [
                isAave
                  ? { to: AAVE_POOL, data: encodeFunctionData({ abi: aavePoolAbi, functionName: "withdraw" as const, args: [USDC, maxUint256, address] }) }
                  : isCompound
                    ? { to: COMET, data: encodeFunctionData({ abi: cometAbi, functionName: "withdraw" as const, args: [USDC, maxUint256] }) }
                    : { to: vaultAddr, data: encodeFunctionData({ abi: erc4626Abi, functionName: "redeem" as const, args: [vaultShares.data ?? 0n, address, address] }) },
              ];
          await sendBatch(calls);
          setMsg({ ok: true, text: "Withdrawn back to your wallet." });
        }
        setAmt("");
        await Promise.all([
          walletUsdc.refetch(),
          isAave ? aavePos.refetch() : Promise.resolve(),
          isCompound ? compoundPos.refetch() : Promise.resolve(),
          isVault ? vaultShares.refetch() : Promise.resolve(),
        ]);
      } catch (e) {
        setMsg({ ok: false, text: humanError(e) });
      } finally {
        setBusy(false);
      }
    },
    [address, picked, pickedName, isAave, isCompound, vaultAddr, vaultShares.data, amount, position, walletUsdc, aavePos, compoundPos],
  );

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">This app works on Base.</p>;

  const depositProblem = amountError ?? (amount !== null && amount > wallet ? "Not enough USDC." : null);
  const withdrawProblem =
    amountError ?? (amount !== null && amount > position ? "That is more than is deposited." : null);

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Best interest on USDC</h1>

      <p>
        Wallet <b data-test="wallet-balance">{formatUnits(wallet, 6)} USDC</b>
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
              {r.name}
              {i === 0 ? " · best" : ""}
            </span>
            <span>{pct(r.ratePct)}</span>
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
            <button className="btn" data-test="max" onClick={() => setAmt(positionReady ? formatUnits(position, 6) : "")}>
              Max
            </button>
          </div>

          <div className="flex gap-2">
            <button
              className="btn btn-primary flex-1"
              data-test="deposit"
              disabled={busy || !picked || amount === null || amount <= 0n || !!depositProblem}
              onClick={() => run("deposit")}
            >
              Deposit
            </button>
            <button
              className="btn flex-1"
              data-test="withdraw"
              disabled={busy || !picked || !positionReady || amount === null || amount <= 0n || !!withdrawProblem}
              onClick={() => run("withdraw")}
            >
              Withdraw
            </button>
          </div>

          {busy && <p className="text-sm opacity-70">Sign once in your wallet…</p>}
          {!busy && depositProblem && amt.trim() !== "" && !withdrawProblem && (
            <p className="text-sm text-error">{depositProblem}</p>
          )}
          <p data-test="result" className={msg && !msg.ok ? "text-sm text-error" : "text-sm"}>
            {msg?.text}
          </p>
        </div>
      </div>
    </div>
  );
};

export default Home;

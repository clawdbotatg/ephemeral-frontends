"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  isAddress,
  maxUint256,
  parseAbi,
  parseUnits,
} from "viem";
import { useAccount, usePublicClient, useReadContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";
import { notification } from "~~/utils/scaffold-eth";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const DECIMALS = 6;
const AAVE_POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB";
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F";
const SECONDS_PER_YEAR = 31_536_000;

const aavePoolAbi = parseAbi([
  "function getReserveData(address asset) view returns ((uint256 configuration, uint128 liquidityIndex, uint128 currentLiquidityRate, uint128 variableBorrowIndex, uint128 currentVariableBorrowRate, uint128 currentStableBorrowRate, uint40 lastUpdateTimestamp, uint16 id, address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress, address interestRateStrategyAddress, uint128 accruedToTreasury, uint128 unbacked, uint128 isolationModeTotalDebt))",
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to)",
]);

const cometAbi = parseAbi([
  "function getUtilization() view returns (uint256)",
  "function getSupplyRate(uint256 utilization) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
  "function supply(address asset, uint256 amount)",
  "function withdraw(address asset, uint256 amount)",
]);

const vaultAbi = parseAbi([
  "function asset() view returns (address)",
  "function balanceOf(address account) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function deposit(uint256 assets, address receiver)",
  "function withdraw(uint256 assets, address receiver, address owner)",
  "function redeem(uint256 shares, address receiver, address owner)",
]);

type Kind = "aave" | "compound" | "morpho";
type Vault = { address: Address; name: string; apy: number | null };

function pct(x: number | null | undefined) {
  if (x === null || x === undefined || !Number.isFinite(x)) return "—";
  return `${x.toFixed(2)}%`;
}

function human(e: any): string {
  const m = String(e?.shortMessage ?? e?.message ?? e ?? "");
  if (/reject|denied|cancel|user denied/i.test(m)) return "You cancelled the request.";
  if (/insufficient funds|not enough/i.test(m)) return "Not enough funds for that.";
  return m.length > 140 ? "The transaction failed." : m || "The transaction failed.";
}

const AMT_RE = /^\d+(\.\d{1,6})?$/;

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const onBase = chainId === 8453;
  const publicClient = usePublicClient();

  const [picked, setPicked] = useState<string | null>(null);
  const [vaults, setVaults] = useState<Vault[]>([]);
  const [vaultsLoading, setVaultsLoading] = useState(false);
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  /* ---------- Morpho vault list (API, then verified on chain) ---------- */
  useEffect(() => {
    if (!onBase || !publicClient) return;
    let dead = false;
    setVaultsLoading(true);
    const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{netApy}}}}`;
    (async () => {
      const found: Vault[] = [];
      try {
        const res = await fetch("https://api.morpho.org/graphql", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }),
        });
        const json = await res.json();
        const items: any[] = json?.data?.vaults?.items ?? [];
        const client = publicClient;
        for (const it of items) {
          if (dead) return;
          if (!it?.address || !isAddress(it.address)) continue;
          try {
            const asset = (await client.readContract({
              address: it.address as Address,
              abi: vaultAbi,
              functionName: "asset",
            })) as Address;
            if (String(asset).toLowerCase() !== USDC.toLowerCase()) continue;
            const netApy = it?.state?.netApy;
            found.push({
              address: it.address as Address,
              name: it?.name ? String(it.name) : "Morpho vault",
              apy: typeof netApy === "number" && Number.isFinite(netApy) ? netApy * 100 : null,
            });
          } catch {
            // not a readable ERC-4626 vault with USDC — skip it
          }
        }
      } catch {
        /* API down: show Aave + Compound only */
      }
      if (!dead) {
        setVaults(found);
        setVaultsLoading(false);
      }
    })();
    return () => {
      dead = true;
    };
  }, [onBase, publicClient]);

  /* ---------- reads ---------- */
  const walletBal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && onBase },
  });

  const aaveData = useReadContract({
    address: AAVE_POOL,
    abi: aavePoolAbi,
    functionName: "getReserveData",
    args: [USDC],
    query: { enabled: onBase },
  });
  const aavePos = useReadContract({
    address: AUSDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && onBase },
  });

  const compUtil = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "getUtilization",
    query: { enabled: onBase },
  });
  const compRate = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "getSupplyRate",
    args: compUtil.data !== undefined ? [compUtil.data] : undefined,
    query: { enabled: onBase && compUtil.data !== undefined },
  });
  const compPos = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && onBase },
  });

  const pickedVault = useMemo(
    () => vaults.find(v => v.address.toLowerCase() === (picked ?? "").toLowerCase()) ?? null,
    [vaults, picked],
  );

  const mShares = useReadContract({
    address: pickedVault?.address,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && onBase && !!pickedVault },
  });
  const mAssets = useReadContract({
    address: pickedVault?.address,
    abi: vaultAbi,
    functionName: "convertToAssets",
    args: mShares.data !== undefined ? [mShares.data] : undefined,
    query: { enabled: !!pickedVault && mShares.data !== undefined },
  });

  /* ---------- rows: best rate first ---------- */
  const aaveApy = useMemo(() => {
    const d = aaveData.data as
      | readonly unknown[]
      | { currentLiquidityRate?: bigint }
      | undefined;
    let rate: bigint | undefined;
    if (Array.isArray(d)) {
      rate = typeof d[2] === "bigint" ? (d[2] as bigint) : undefined;
    } else if (d && typeof d === "object") {
      rate = (d as { currentLiquidityRate?: bigint }).currentLiquidityRate;
    }
    if (rate === undefined) return null;
    return (Number(rate) / 1e27) * 100;
  }, [aaveData.data]);

  const compApy = useMemo(() => {
    if (compRate.data === undefined) return null;
    return (Number(compRate.data) / 1e18) * SECONDS_PER_YEAR * 100;
  }, [compRate.data]);

  const rows = useMemo(() => {
    const all = [
      { id: "aave", kind: "aave" as Kind, name: "Aave v3", apy: aaveApy },
      { id: "compound", kind: "compound" as Kind, name: "Compound v3", apy: compApy },
      ...vaults.map(v => ({ id: v.address.toLowerCase(), kind: "morpho" as Kind, name: v.name, apy: v.apy })),
    ];
    return all.sort((a, b) => {
      const av = a.apy ?? -1;
      const bv = b.apy ?? -1;
      return bv - av;
    });
  }, [aaveApy, compApy, vaults]);

  const pickedRow = useMemo(() => rows.find(r => r.id === picked) ?? null, [rows, picked]);
  const kind = pickedRow?.kind ?? null;

  const position = useMemo<bigint | undefined>(() => {
    if (kind === "aave") return aavePos.data ?? undefined;
    if (kind === "compound") return compPos.data ?? undefined;
    if (kind === "morpho") return mAssets.data ?? undefined;
    return undefined;
  }, [kind, aavePos.data, compPos.data, mAssets.data]);

  const have = walletBal.data ?? 0n;

  let amount: bigint | null = null;
  const typed = amt.trim();
  if (typed !== "" && AMT_RE.test(typed)) {
    try {
      amount = parseUnits(typed, DECIMALS);
    } catch {
      amount = null;
    }
  }

  const depositProblem = !pickedRow
    ? "Pick a place first."
    : typed === ""
      ? "Enter an amount."
      : amount === null
        ? "Use a number like 1.5."
        : amount <= 0n
          ? "Enter an amount above zero."
          : amount > have
            ? "Not enough USDC in your wallet."
            : null;

  const withdrawProblem = !pickedRow
    ? "Pick a place first."
    : typed === ""
      ? "Enter an amount."
      : amount === null
        ? "Use a number like 1.5."
        : amount <= 0n
          ? "Enter an amount above zero."
          : position === undefined
            ? "Reading your position…"
            : amount > position
              ? "That is more than you have deposited there."
              : null;

  const refreshAll = useCallback(async () => {
    await Promise.all([
      walletBal.refetch(),
      aavePos.refetch(),
      compPos.refetch(),
      aaveData.refetch(),
      compUtil.refetch(),
      mShares.refetch(),
    ]);
  }, [walletBal, aavePos, compPos, aaveData, compUtil, mShares]);

  async function doDeposit() {
    if (!address || !pickedRow || amount === null) return;
    setBusy(true);
    setMsg(null);
    try {
      const target =
        kind === "morpho" ? (pickedVault?.address as Address) : kind === "aave" ? AAVE_POOL : COMET;
      let action: `0x${string}`;
      if (kind === "aave") {
        action = encodeFunctionData({
          abi: aavePoolAbi,
          functionName: "supply",
          args: [USDC, amount, address, 0],
        });
      } else if (kind === "compound") {
        action = encodeFunctionData({
          abi: cometAbi,
          functionName: "supply",
          args: [USDC, amount],
        });
      } else {
        action = encodeFunctionData({
          abi: vaultAbi,
          functionName: "deposit",
          args: [amount, address],
        });
      }
      await sendBatch([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [target, amount] }) },
        { to: target, data: action },
      ]);
      setMsg({ ok: true, text: `Deposited ${typed} USDC into ${pickedRow.name}.` });
      notification.success("Deposit landed.");
      setAmt("");
      await refreshAll();
    } catch (e) {
      const t = human(e);
      setMsg({ ok: false, text: t });
      notification.error(t);
    } finally {
      setBusy(false);
    }
  }

  async function doWithdraw() {
    if (!address || !pickedRow || amount === null) return;
    setBusy(true);
    setMsg(null);
    try {
      const pos = position ?? 0n;
      const all = amount >= pos;
      if (kind === "morpho") {
        const v = pickedVault?.address as Address;
        let action: `0x${string}`;
        if (all) {
          const shares = await publicClient!.readContract({
            address: v,
            abi: vaultAbi,
            functionName: "balanceOf",
            args: [address],
          });
          action = encodeFunctionData({
            abi: vaultAbi,
            functionName: "redeem",
            args: [shares, address, address],
          });
        } else {
          action = encodeFunctionData({
            abi: vaultAbi,
            functionName: "withdraw",
            args: [amount, address, address],
          });
        }
        await sendBatch([{ to: v, data: action }]);
      } else if (kind === "aave") {
        await sendBatch([
          {
            to: AAVE_POOL,
            data: encodeFunctionData({
              abi: aavePoolAbi,
              functionName: "withdraw",
              args: [USDC, all ? maxUint256 : amount, address],
            }),
          },
        ]);
      } else {
        await sendBatch([
          {
            to: COMET,
            data: encodeFunctionData({
              abi: cometAbi,
              functionName: "withdraw",
              args: [USDC, all ? maxUint256 : amount],
            }),
          },
        ]);
      }
      setMsg({
        ok: true,
        text: all
          ? `Withdrew everything from ${pickedRow.name}.`
          : `Withdrew ${typed} USDC from ${pickedRow.name}.`,
      });
      notification.success("Withdrawal landed.");
      setAmt("");
      await refreshAll();
    } catch (e) {
      const t = human(e);
      setMsg({ ok: false, text: t });
      notification.error(t);
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onBase) return <p className="p-4">This app works on Base.</p>;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4">
      <h1 className="text-2xl font-bold">Best USDC rate on Base</h1>

      <div className="stats stats-horizontal shadow">
        <div className="stat">
          <div className="stat-title">Wallet</div>
          <div className="stat-value text-lg">
            <b data-test="wallet-balance">{formatUnits(have, DECIMALS)} USDC</b>
          </div>
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body gap-2 p-4">
          <h2 className="card-title text-base">Places, best rate first</h2>
          {vaultsLoading && <p className="text-sm opacity-70">Loading Morpho vaults…</p>}
          <div className="flex flex-col gap-2">
            {rows.map((r, i) => (
              <button
                key={r.id}
                data-test="source"
                data-id={r.id}
                onClick={() => {
                  setPicked(r.id);
                  setMsg(null);
                  setAmt("");
                }}
                className={`btn btn-block justify-between ${picked === r.id ? "btn-primary" : "btn-ghost"} ${
                  i === 0 && r.apy !== null ? "border border-success" : ""
                }`}
              >
                <span>
                  {r.name}
                  {i === 0 && r.apy !== null ? " · best" : ""}
                </span>
                <span>{pct(r.apy)}</span>
              </button>
            ))}
            {!vaultsLoading && vaults.length === 0 && (
              <p className="text-sm opacity-70">No Morpho USDC vaults listed right now.</p>
            )}
          </div>
        </div>
      </div>

      {pickedRow && (
        <div className="card bg-base-100 shadow">
          <div className="card-body gap-3 p-4">
            <h2 className="card-title text-base">{pickedRow.name}</h2>

            <p>
              You have here{" "}
              <b data-test="position">
                {position === undefined ? "…" : `${formatUnits(position, DECIMALS)} USDC`}
              </b>
            </p>

            <div className="flex items-center gap-2">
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
                data-test="max"
                disabled={position === undefined}
                onClick={() => setAmt(position === undefined ? "" : formatUnits(position, DECIMALS))}
              >
                Max
              </button>
            </div>

            <div className="flex gap-2">
              <button
                className="btn btn-primary flex-1"
                onClick={doDeposit}
                disabled={busy || !!depositProblem}
                data-test="deposit"
              >
                {busy ? "Sign in your wallet…" : "Deposit"}
              </button>
              <button
                className="btn btn-secondary flex-1"
                onClick={doWithdraw}
                disabled={busy || !!withdrawProblem}
                data-test="withdraw"
              >
                Withdraw
              </button>
            </div>

            <div data-test="result" className={msg && !msg.ok ? "text-error text-sm" : "text-sm"}>
              {msg?.text}
            </div>
            {!msg && withdrawProblem && (typed !== "" || position !== undefined) && (
              <p className="text-sm opacity-70">{withdrawProblem}</p>
            )}
            {!msg && depositProblem && (typed !== "" || have > 0n) && (
              <p className="text-sm opacity-70">{depositProblem}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default Home;

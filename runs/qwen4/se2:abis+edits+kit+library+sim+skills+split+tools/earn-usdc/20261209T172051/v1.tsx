"use client";

import { useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  getAddress,
  maxUint256,
  parseAbi,
  parseUnits,
} from "viem";
import { useAccount, usePublicClient, useReadContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

// Base (8453)
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const AAVE_POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const A_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aave position token
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F"; // compound v3 USDC

const poolAbi = parseAbi([
  "function getReserveData(address) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))",
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to)",
]);

const cometAbi = parseAbi([
  "function getUtilization() view returns (uint256)",
  "function getSupplyRate(uint256 utilization) view returns (uint256)",
  "function supply(address asset, uint256 amount)",
  "function withdraw(address asset, uint256 amount)",
  "function balanceOf(address) view returns (uint256)",
]);

const vaultAbi = parseAbi([
  "function asset() view returns (address)",
  "function balanceOf(address) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function deposit(uint256 assets, address receiver)",
  "function withdraw(uint256 assets, address receiver, address owner)",
  "function redeem(uint256 shares, address receiver, address owner)",
]);

type Vault = { address: Address; dataId: string; name: string; apy: number | null };
type Row = { id: string; dataId: string; name: string; apy: number | null };

const fmtPct = (apy: number | null) => (apy === null ? "—" : `${apy.toFixed(2)}%`);

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();
  const onBase = chainId === 8453;

  const [vaults, setVaults] = useState<Vault[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState<null | "deposit" | "withdraw">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // --- USDC in the wallet
  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && onBase },
  });

  // --- rates
  const aaveReserve = useReadContract({
    address: AAVE_POOL,
    abi: poolAbi,
    functionName: "getReserveData",
    args: [USDC],
    query: { enabled: onBase },
  });
  const util = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "getUtilization",
    query: { enabled: onBase },
  });
  const supplyRate = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "getSupplyRate",
    args: util.data !== undefined ? [util.data] : undefined,
    query: { enabled: onBase && util.data !== undefined },
  });

  // --- Morpho vault list (API, then verified on chain with asset())
  useEffect(() => {
    if (!publicClient || !onBase) return;
    let cancelled = false;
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
        const verified: Vault[] = [];
        for (const it of items) {
          try {
            const asset = (await publicClient.readContract({
              address: getAddress(it.address),
              abi: vaultAbi,
              functionName: "asset",
            })) as Address;
            if (asset.toLowerCase() !== USDC.toLowerCase()) continue;
            const apy = typeof it?.state?.netApy === "number" ? it.state.netApy * 100 : null;
            verified.push({ address: getAddress(it.address), dataId: it.address, name: it.name, apy });
          } catch {}
        }
        if (!cancelled) setVaults(verified);
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, [publicClient, onBase]);

  const aaveApy = aaveReserve.data !== undefined ? Number((aaveReserve.data as any)[2]) / 1e27 : null;
  const compoundApy =
    supplyRate.data !== undefined ? (Number(supplyRate.data) / 1e18) * 31_536_000 : null;

  const rows: Row[] = useMemo(() => {
    const r: Row[] = [
      { id: "aave", dataId: "aave", name: "Aave", apy: aaveApy },
      { id: "compound", dataId: "compound", name: "Compound", apy: compoundApy },
      ...vaults.map(v => ({ id: v.address, dataId: v.dataId, name: v.name, apy: v.apy })),
    ];
    return r.sort((a, b) => (b.apy ?? -1) - (a.apy ?? -1));
  }, [aaveApy, compoundApy, vaults]);

  // pick the best row once we know something
  useEffect(() => {
    if (rows.length === 0) return;
    if (!selected || !rows.some(r => r.id === selected)) setSelected(rows[0].id);
  }, [rows, selected]);

  const isAave = selected === "aave";
  const isCompound = selected === "compound";
  const isVault = !!selected && !isAave && !isCompound;
  const vaultAddr = isVault ? (selected as Address) : undefined;

  // --- positions (only for the picked place)
  const aavePos = useReadContract({
    address: A_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && onBase && isAave },
  });
  const compoundPos = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && onBase && isCompound },
  });
  const vaultShares = useReadContract({
    address: vaultAddr,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && onBase && isVault },
  });
  const vaultPos = useReadContract({
    address: vaultAddr,
    abi: vaultAbi,
    functionName: "convertToAssets",
    args: vaultShares.data !== undefined ? [vaultShares.data] : undefined,
    query: { enabled: isVault && vaultShares.data !== undefined },
  });

  const walletUsdc = usdc.data ?? 0n;
  const position = isAave
    ? (aavePos.data ?? 0n)
    : isCompound
      ? (compoundPos.data ?? 0n)
      : (vaultPos.data ?? 0n);

  // --- amount: whole coins in, bigint out. Never a float.
  let amount = 0n;
  let amountErr: string | null = null;
  if (amt.trim() !== "") {
    try {
      amount = parseUnits(amt.trim(), 6);
    } catch {
      amountErr = "Enter a valid amount.";
    }
  }

  const depositProblem =
    amountErr ??
    (amount <= 0n ? "Enter an amount." : amount > walletUsdc ? "Not enough USDC." : null);
  const withdrawProblem =
    amountErr ?? (amount <= 0n ? "Enter an amount." : amount > position ? "More than your position." : null);

  const refetchAll = async () => {
    await Promise.all([
      usdc.refetch(),
      aaveReserve.refetch(),
      util.refetch(),
      isAave ? aavePos.refetch() : Promise.resolve(),
      isCompound ? compoundPos.refetch() : Promise.resolve(),
      isVault ? vaultShares.refetch() : Promise.resolve(),
    ]);
  };

  async function act(kind: "deposit" | "withdraw") {
    if (!address || !selected || !onBase) return;
    setBusy(kind);
    setMsg(null);
    try {
      const spender: Address = isAave ? AAVE_POOL : isCompound ? COMET : (selected as Address);
      const calls: { to: Address; data: `0x${string}` }[] = [
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [spender, amount],
          }),
        },
      ];

      if (kind === "deposit") {
        if (isAave) {
          calls.push({
            to: AAVE_POOL,
            data: encodeFunctionData({
              abi: poolAbi,
              functionName: "supply",
              args: [USDC, amount, address, 0],
            }),
          });
        } else if (isCompound) {
          calls.push({
            to: COMET,
            data: encodeFunctionData({
              abi: cometAbi,
              functionName: "supply",
              args: [USDC, amount],
            }),
          });
        } else {
          calls.push({
            to: spender,
            data: encodeFunctionData({
              abi: vaultAbi,
              functionName: "deposit",
              args: [amount, address],
            }),
          });
        }
      } else {
        if (isAave) {
          calls.push({
            to: AAVE_POOL,
            data: encodeFunctionData({
              abi: poolAbi,
              functionName: "withdraw",
              args: [USDC, amount >= position ? maxUint256 : amount, address],
            }),
          });
        } else if (isCompound) {
          calls.push({
            to: COMET,
            data: encodeFunctionData({
              abi: cometAbi,
              functionName: "withdraw",
              args: [USDC, amount >= position ? maxUint256 : amount],
            }),
          });
        } else if (amount >= position && publicClient) {
          // leave nothing behind: redeem the whole share balance
          const shares = (await publicClient.readContract({
            address: spender,
            abi: vaultAbi,
            functionName: "balanceOf",
            args: [address],
          })) as bigint;
          calls.push({
            to: spender,
            data: encodeFunctionData({
              abi: vaultAbi,
              functionName: "redeem",
              args: [shares, address, address],
            }),
          });
        } else {
          calls.push({
            to: spender,
            data: encodeFunctionData({
              abi: vaultAbi,
              functionName: "withdraw",
              args: [amount, address, address],
            }),
          });
        }
      }

      await sendBatch(calls);
      setMsg({ ok: true, text: kind === "deposit" ? `Deposited ${amt} USDC.` : `Withdrew ${amt} USDC.` });
      setAmt("");
      await refetchAll();
    } catch (e: any) {
      const m = e?.shortMessage ?? e?.message ?? "It failed.";
      setMsg({ ok: false, text: /reject|denied|cancel/i.test(m) ? "Cancelled." : m });
    } finally {
      setBusy(null);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onBase) return <p className="p-4">This app works on Base.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-lg mx-auto w-full">
      <h1 className="text-xl font-bold">Best USDC rate on Base</h1>

      <div className="card bg-base-100 shadow p-4">
        <p>
          <span className="opacity-70">USDC in wallet</span>{" "}
          <b data-test="wallet-balance">{formatUnits(walletUsdc, 6)} USDC</b>
        </p>
      </div>

      <div className="flex flex-col gap-2">
        {rows.map(r => (
          <button
            key={r.id}
            data-test="source"
            data-id={r.dataId}
            onClick={() => setSelected(r.id)}
            className={`btn btn-block justify-between ${selected === r.id ? "btn-primary" : "btn-ghost border border-base-300"}`}
          >
            <span className="truncate">{r.name}</span>
            <span>{fmtPct(r.apy)}</span>
          </button>
        ))}
        {rows.length === 0 && <p className="opacity-70">Loading rates…</p>}
      </div>

      {selected && (
        <div className="card bg-base-100 shadow p-4 flex flex-col gap-3">
          <p className="font-semibold truncate">{rows.find(r => r.id === selected)?.name ?? selected}</p>
          <p>
            <span className="opacity-70">Deposited</span>{" "}
            <b data-test="position">{formatUnits(position, 6)} USDC</b>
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
              onClick={() => setAmt(position > 0n ? formatUnits(position, 6) : "")}
              data-test="max"
            >
              Max
            </button>
          </div>

          {amt.trim() !== "" && (depositProblem || withdrawProblem) && (
            <p className="text-sm text-error">{amountErr ?? (busy === "withdraw" ? withdrawProblem : depositProblem)}</p>
          )}

          <div className="flex gap-2">
            <button
              className="btn btn-primary flex-1"
              onClick={() => act("deposit")}
              disabled={!!depositProblem || busy !== null}
              data-test="deposit"
            >
              {busy === "deposit" ? "Sign in your wallet…" : "Deposit"}
            </button>
            <button
              className="btn flex-1"
              onClick={() => act("withdraw")}
              disabled={!!withdrawProblem || busy !== null}
              data-test="withdraw"
            >
              {busy === "withdraw" ? "Sign in your wallet…" : "Withdraw"}
            </button>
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

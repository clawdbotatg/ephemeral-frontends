"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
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
import { useAccount, usePublicClient, useReadContract, useReadContracts } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const AAVE_POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const A_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aBasUSDC, 6 decimals
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F"; // Compound v3 USDC

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to)",
  "function getReserveData(address asset) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))",
]);

const cometAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function supply(address asset, uint256 amount)",
  "function withdraw(address asset, uint256 amount)",
  "function getUtilization() view returns (uint256)",
  "function getSupplyRate(uint256 utilization) view returns (uint256)",
]);

const vaultAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function asset() view returns (address)",
  "function deposit(uint256 assets, address receiver)",
  "function withdraw(uint256 assets, address receiver, address owner)",
  "function redeem(uint256 shares, address receiver, address owner)",
]);

type Kind = "aave" | "compound" | "vault";
type Place = { id: string; kind: Kind; name: string; rate: number | null };
type MorphoVault = { address: string; name: string; netApy: number | null };

const YEAR_SECONDS = 31_536_000n;

/** 6-decimal USDC string, no trailing zeros. */
function usd(v: bigint): string {
  let s = formatUnits(v, 6);
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s === "" ? "0" : s;
}

function pct(r: number | null): string {
  return r === null || !Number.isFinite(r) ? "—" : `${(r * 100).toFixed(2)}%`;
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const ready = !!address && chainId === 8453;

  // ---- wallet USDC
  const walletBal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: ready },
  });

  // ---- rates
  const aaveReserve = useReadContract({
    address: AAVE_POOL,
    abi: poolAbi,
    functionName: "getReserveData",
    args: [USDC],
    query: { enabled: ready },
  });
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
    args: compoundUtil.data !== undefined ? [compoundUtil.data] : undefined,
    query: { enabled: compoundUtil.data !== undefined },
  });

  // ---- Morpho USDC vaults (the one allowed external read; no on-chain registry)
  const [morpho, setMorpho] = useState<MorphoVault[]>([]);
  const [morphoErr, setMorphoErr] = useState(false);
  const loadMorpho = useCallback(async () => {
    try {
      const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy}}}}`;
      const res = await fetch("https://api.morpho.org/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }),
      });
      const json = await res.json();
      const items: any[] = json?.data?.vaults?.items ?? [];
      setMorpho(
        items.map(v => ({
          address: String(v.address) as string,
          name: String(v.name ?? "Morpho vault"),
          netApy: typeof v?.state?.netApy === "number" ? v.state.netApy : null,
        })),
      );
      setMorphoErr(false);
    } catch {
      setMorpho([]);
      setMorphoErr(true);
    }
  }, []);

  useEffect(() => {
    if (ready) void loadMorpho();
  }, [ready, loadMorpho]);

  // ---- never trust the API's addresses. eth_getCode never errors (a missing
  // contract just returns 0x), so check code first, then asset() on chain for
  // only the addresses that have it.
  const publicClient = usePublicClient();
  const [liveVaults, setLiveVaults] = useState<MorphoVault[]>([]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!publicClient || morpho.length === 0) return;
      try {
        const codes = await Promise.all(
          morpho.map(async v => {
            try {
              // eth_getCode never fails for a missing contract; it returns 0x
              return (await publicClient.request({
                method: "eth_getCode",
                params: [v.address, "latest"],
              })) as string;
            } catch {
              return "0x";
            }
          }),
        );
        if (!cancelled)
          setLiveVaults(morpho.filter((_, i) => codes[i] !== "0x"));
      } catch {
        if (!cancelled) setLiveVaults([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [morpho, publicClient]);

  const vaultAssetsRead = useReadContracts({
    contracts: useMemo(
      () =>
        liveVaults.map(v => ({
          address: v.address as Address,
          abi: vaultAbi,
          functionName: "asset" as const,
        })),
      [liveVaults],
    ),
    query: { enabled: liveVaults.length > 0 },
  });

  const safeVaults = useMemo(
    () =>
      liveVaults.filter((v, i) => {
        const r = vaultAssetsRead.data?.[i];
        return r?.status === "success" && (r.result as Address).toLowerCase() === USDC.toLowerCase();
      }),
    [liveVaults, vaultAssetsRead.data],
  );

  const places = useMemo<Place[]>(() => {
    const out: Place[] = [];
    const aaveRate = aaveReserve.data?.[2];
    out.push({
      id: "aave",
      kind: "aave",
      name: "Aave",
      rate: aaveRate === undefined ? null : Number(aaveRate) / 1e27,
    });
    out.push({
      id: "compound",
      kind: "compound",
      name: "Compound",
      rate: compoundRate.data === undefined ? null : Number(compoundRate.data) / 1e18 * 31_536_000,
    });
    for (const v of safeVaults)
      out.push({ id: v.address, kind: "vault", name: v.name, rate: v.netApy });
    return out.sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1));
  }, [aaveReserve.data, compoundRate.data, safeVaults]);

  const [selected, setSelected] = useState<string | null>(null);
  const picked = places.find(p => p.id === selected) ?? null;
  useEffect(() => {
    if (!picked && places.length > 0) setSelected(places[0].id);
  }, [picked, places]);

  const kind = picked?.kind;
  const vaultAddr = kind === "vault" ? (picked!.id as Address) : undefined;

  // ---- position in the picked place
  const aavePos = useReadContract({
    address: A_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: ready && kind === "aave" },
  });
  const compoundPos = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: ready && kind === "compound" },
  });
  const vaultShares = useReadContract({
    address: vaultAddr,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: ready && !!vaultAddr },
  });
  const vaultPos = useReadContract({
    address: vaultAddr,
    abi: vaultAbi,
    functionName: "convertToAssets",
    args: [vaultShares.data ?? 0n],
    query: { enabled: !!vaultAddr && vaultShares.data !== undefined },
  });

  const position =
    kind === "aave"
      ? (aavePos.data ?? 0n)
      : kind === "compound"
        ? (compoundPos.data ?? 0n)
        : (vaultPos.data ?? 0n);

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = useCallback(async () => {
    await Promise.all([
      walletBal.refetch(),
      aaveReserve.refetch(),
      compoundUtil.refetch(),
      aavePos.refetch(),
      compoundPos.refetch(),
      vaultShares.refetch(),
      vaultPos.refetch(),
    ]);
  }, [
    walletBal, aaveReserve, compoundUtil, aavePos, compoundPos, vaultShares, vaultPos,
  ]);

  // ---- amount, string math only
  let amount = 0n;
  let badAmount = false;
  if (amt.trim() !== "") {
    if (/^\d+(\.\d{0,6})?$/.test(amt.trim())) {
      try {
        amount = parseUnits(amt.trim(), 6);
      } catch {
        badAmount = true;
      }
    } else badAmount = true;
  }

  const have = walletBal.data ?? 0n;
  const isAll = amt.trim() !== "" && amount === position;

  let problem: string | null = null;
  if (badAmount) problem = "Use a number with up to 6 decimals.";
  else if (amt.trim() === "") problem = "Enter an amount.";
  else if (amount <= 0n) problem = "Enter an amount.";
  else if (amount > have) problem = "Not enough USDC in the wallet.";
  const wProblem: string | null = badAmount
    ? "Use a number with up to 6 decimals."
    : amt.trim() === ""
      ? "Enter an amount."
      : amount <= 0n
        ? "Enter an amount."
        : amount > position
          ? "You have less deposited there."
          : null;

  function pick(p: Place) {
    if (p.id === selected) return;
    setSelected(p.id);
    setAmt("");
    setMsg(null);
  }

  function maxOut() {
    setAmt(usd(position));
    setMsg(null);
  }

  async function submit(mode: "deposit" | "withdraw") {
    if (!address || !picked || busy) return;
    const bad = mode === "deposit" ? problem : wProblem;
    if (bad) {
      setMsg({ ok: false, text: bad });
      return;
    }
    setBusy(true);
    setMsg(null);
    const all = mode === "withdraw" && isAll;
    try {
      if (mode === "deposit") {
        await sendBatch([
          {
            to: USDC,
            data: encodeFunctionData({
              abi: erc20Abi,
              functionName: "approve",
              args: [picked.kind === "aave" ? AAVE_POOL : picked.kind === "compound" ? COMET : (picked.id as Address), amount],
            }),
          },
          {
            to: picked.kind === "aave" ? AAVE_POOL : picked.kind === "compound" ? COMET : (picked.id as Address),
            data:
              picked.kind === "aave"
                ? encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [USDC, amount, address, 0] })
                : picked.kind === "compound"
                  ? encodeFunctionData({ abi: cometAbi, functionName: "supply", args: [USDC, amount] })
                  : encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, address] }),
          },
        ]);
        setMsg({ ok: true, text: `Deposited ${usd(amount)} USDC into ${picked.name}.` });
      } else {
        const target =
          picked.kind === "aave" ? AAVE_POOL : picked.kind === "compound" ? COMET : (picked.id as Address);
        let data: `0x${string}`;
        let what: string;
        if (picked.kind === "aave") {
          data = encodeFunctionData({
            abi: poolAbi,
            functionName: "withdraw",
            args: [USDC, all ? maxUint256 : amount, address],
          });
          what = all ? "your whole Aave position" : `${usd(amount)} USDC`;
        } else if (picked.kind === "compound") {
          data = encodeFunctionData({
            abi: cometAbi,
            functionName: "withdraw",
            args: [USDC, all ? maxUint256 : amount],
          });
          what = all ? "your whole Compound position" : `${usd(amount)} USDC`;
        } else if (all) {
          const shares = vaultShares.data ?? 0n;
          data = encodeFunctionData({
            abi: vaultAbi,
            functionName: "redeem",
            args: [shares, address, address],
          });
          what = "your whole vault position";
        } else {
          data = encodeFunctionData({
            abi: vaultAbi,
            functionName: "withdraw",
            args: [amount, address, address],
          });
          what = `${usd(amount)} USDC`;
        }
        await sendBatch([{ to: target, data }]);
        setMsg({ ok: true, text: `Withdrew ${what}.` });
      }
      setAmt("");
      await refresh();
    } catch (e: any) {
      const raw = String(e?.shortMessage ?? e?.message ?? e ?? "");
      setMsg({
        ok: false,
        text: /reject|denied|cancel|user rejected/i.test(raw)
          ? "Cancelled in the wallet."
          : raw.slice(0, 160) || "The wallet refused it.",
      });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">This app works on Base.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-lg mx-auto w-full">
      <h1 className="text-2xl font-bold">Best USDC yield</h1>

      <div className="card bg-base-100 shadow p-4">
        <span className="text-sm opacity-70">USDC in your wallet</span>
        <b data-test="wallet-balance" className="text-xl">
          {usd(have)} USDC
        </b>
      </div>

      <div className="flex flex-col gap-2" data-test="list">
        {places.map(p => (
          <button
            key={p.id}
            data-test="source"
            data-id={p.id}
            onClick={() => pick(p)}
            className={`btn justify-between w-full ${p.id === picked?.id ? "btn-primary" : "btn-ghost"}`}
          >
            <span className="truncate">{p.name}</span>
            <span data-test="rate" className="font-mono">
              {pct(p.rate)}
            </span>
          </button>
        ))}
        {places.length === 0 && <p className="opacity-70 text-sm">Loading markets…</p>}
        {morphoErr && (
          <p className="text-sm opacity-70">
            Vault list unavailable — showing Aave and Compound.{" "}
            <button className="link" onClick={() => void loadMorpho()}>
              retry
            </button>
          </p>
        )}
      </div>

      {picked && (
        <div className="card bg-base-100 shadow p-4 gap-3 flex flex-col">
          <div className="flex justify-between items-baseline">
            <span className="font-semibold">{picked.name}</span>
            <span className="font-mono">{pct(picked.rate)}</span>
          </div>

          <div>
            <span className="text-sm opacity-70">Deposited there</span>
            <div>
              <b data-test="position">{usd(position)} USDC</b>
            </div>
          </div>

          <div className="flex gap-2 items-stretch">
            <input
              className="input input-bordered w-full"
              placeholder="0.00"
              inputMode="decimal"
              value={amt}
              onChange={e => setAmt(e.target.value)}
              data-test="amount"
            />
            <button className="btn" onClick={maxOut} disabled={busy || position <= 0n} data-test="max">
              Max
            </button>
          </div>

          {(amt !== "" || badAmount) && problem && amt.trim() !== "" && (
            <p className="text-sm text-error">{problem}</p>
          )}
          {amt.trim() !== "" && wProblem && (
            <p className="text-sm text-error">{wProblem}</p>
          )}

          <div className="flex gap-2">
            <button
              className="btn btn-primary flex-1"
              onClick={() => submit("deposit")}
              disabled={busy || !!problem}
              data-test="deposit"
            >
              {busy ? "Sign in your wallet…" : "Deposit"}
            </button>
            <button
              className="btn flex-1"
              onClick={() => submit("withdraw")}
              disabled={busy || !!wProblem}
              data-test="withdraw"
            >
              Withdraw
            </button>
          </div>

          <div data-test="result" className={msg && !msg.ok ? "text-error text-sm" : "text-sm"}>
            {msg?.text}
          </div>
        </div>
      )}
    </div>
  );
};

export default Home;

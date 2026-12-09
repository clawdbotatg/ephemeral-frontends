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
import { useAccount, useReadContract, useReadContracts, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";
import { sendBatch } from "~~/utils/safeBatch";

const USDC: Record<number, Address> = {
  1: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", // Ethereum
  8453: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", // Base
};

const vaultAbi = parseAbi([
  "function asset() view returns (address)",
  "function balanceOf(address account) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function deposit(uint256 assets, address receiver)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256)",
]);

type Item = { address: Address; name: string; apy: number | null };

const NUM = /^[0-9]*\.?[0-9]*$/;

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const usdc = chainId && USDC[chainId] ? USDC[chainId] : undefined;
  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [items, setItems] = useState<Item[]>([]);
  const [listState, setListState] = useState<"loading" | "ready" | "error">("loading");
  const [selected, setSelected] = useState<Address | null>(null);
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState<null | "deposit" | "withdraw">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  /* ---- vault list from Morpho's API (the one allowed outside call) ---- */
  useEffect(() => {
    if (!chainId || !USDC[chainId]) return;
    const ctrl = new AbortController();
    setListState("loading");
    (async () => {
      const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
      try {
        const res = await fetch("https://api.morpho.org/graphql", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query, variables: { c: [chainId], a: [USDC[chainId]], n: 6 } }),
          signal: ctrl.signal,
        });
        const json = await res.json();
        const raw: any[] = json?.data?.vaults?.items ?? [];
        setItems(
          raw
            .filter(v => typeof v?.address === "string")
            .map(v => ({
              address: v.address as Address,
              name: String(v.name ?? "Vault"),
              apy: typeof v?.state?.netApy === "number" ? v.state.netApy : null,
            })),
        );
        setListState("ready");
      } catch {
        if (!ctrl.signal.aborted) setListState("error");
      }
    })();
    return () => ctrl.abort();
  }, [chainId]);

  /* ---- never trust the API: keep only vaults whose asset() is USDC ---- */
  const assetReads = useReadContracts({
    contracts: useMemo(
      () => items.map(v => ({ address: v.address, abi: vaultAbi, functionName: "asset" as const })),
      [items],
    ),
    query: { enabled: items.length > 0 && !!usdc },
  });

  const verified = useMemo(() => {
    if (assetReads.status !== "success" || !assetReads.data || !usdc) return [] as Item[];
    return items.filter((v, i) => {
      const r = assetReads.data[i];
      return r?.status === "success" && (r.result as Address).toLowerCase() === usdc.toLowerCase();
    });
  }, [assetReads, items, usdc]);

  /* ---- auto-pick the first real vault so the page is usable ---- */
  useEffect(() => {
    if (verified.length === 0) {
      if (selected !== null) setSelected(null);
      return;
    }
    if (!selected || !verified.some(v => v.address === selected)) {
      setSelected(verified[0].address);
      setAmt("");
      setMsg(null);
    }
  }, [verified, selected]);

  /* ---- reads ---- */
  const usdcBal = useReadContract({
    address: usdc,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && !!usdc },
  });

  const shareReads = useReadContracts({
    contracts: useMemo(
      () =>
        verified.map(v => ({
          address: v.address,
          abi: vaultAbi,
          functionName: "balanceOf" as const,
          args: [address ?? ("0x0000000000000000000000000000000000000000" as Address)],
        })),
      [verified, address],
    ),
    query: { enabled: verified.length > 0 && !!address && !!usdc },
  });

  const idx = selected ? verified.findIndex(v => v.address === selected) : -1;
  const shares =
    idx >= 0 && shareReads.data?.[idx]?.status === "success"
      ? (shareReads.data[idx]!.result as bigint)
      : undefined;

  const posRead = useReadContract({
    address: selected ?? undefined,
    abi: vaultAbi,
    functionName: "convertToAssets",
    args: [shares ?? 0n],
    query: { enabled: shares !== undefined && !!selected },
  });

  /* ---- amount typed in whole coins, parsed without floats ---- */
  let amount = 0n;
  let amtErr: string | null = null;
  const trimmed = amt.trim();
  if (trimmed !== "") {
    if (!NUM.test(trimmed) || !/\d/.test(trimmed)) amtErr = "Use a number like 25 or 25.5.";
    else {
      try {
        amount = parseUnits(trimmed, 6);
      } catch {
        amtErr = "Too many decimals.";
      }
    }
  }

  const have = usdcBal.data ?? 0n;
  const position = posRead.data ?? 0n;

  const depProblem = !selected
    ? "Pick a vault."
    : amtErr ?? (amount <= 0n ? "Enter an amount." : amount > have ? "Not enough USDC in the wallet." : null);
  const wdProblem = !selected
    ? "Pick a vault."
    : amtErr ?? (amount <= 0n ? "Enter an amount." : amount > position ? "More than you hold in this vault." : null);

  function human(e: any) {
    const m = String(e?.shortMessage ?? e?.message ?? "");
    if (/reject|denied|cancel|user refused/i.test(m)) return "Cancelled in the wallet.";
    return (m.split("\n")[0] || "It failed.").slice(0, 160);
  }

  async function refreshAll() {
    await Promise.all([usdcBal.refetch(), shareReads.refetch(), posRead.refetch()]);
  }

  async function deposit() {
    if (!selected || !address || !usdc || depProblem) return;
    setBusy("deposit");
    setMsg(null);
    try {
      await sendBatch([
        {
          to: usdc,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [selected, amount], // exact amount, never unlimited
          }),
        },
        {
          to: selected,
          data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, address] }),
        },
      ]);
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, 6)} USDC.` });
      setAmt("");
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: human(e) });
    } finally {
      setBusy(null);
    }
  }

  async function withdraw() {
    if (!selected || !address || wdProblem) return;
    setBusy("withdraw");
    setMsg(null);
    try {
      if (amount >= position) {
        // Full exit: redeem every share so nothing is left behind.
        const all = await writeContractAsync({
          address: selected,
          abi: vaultAbi,
          functionName: "redeem",
          args: [shares ?? 0n, address, address],
        });
        if (!all) throw new Error("no tx");
        setMsg({ ok: true, text: `Withdrew all ${formatUnits(position, 6)} USDC.` });
      } else {
        await writeTx(() =>
          writeContractAsync({
            address: selected,
            abi: vaultAbi,
            functionName: "withdraw",
            args: [amount, address, address],
          }),
        );
        setMsg({ ok: true, text: `Withdrew ${formatUnits(amount, 6)} USDC.` });
      }
      setAmt("");
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: human(e) });
    } finally {
      setBusy(null);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!usdc)
    return <p className="p-4 text-sm">This app works on Base{chainId ? ` (you are on chain ${chainId})` : ""}.</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <div className="card bg-base-100 shadow">
        <div className="card-body p-4">
          <h2 className="text-lg font-semibold">Earn on USDC</h2>
          <p className="text-sm opacity-70">Morpho vaults, biggest USDC vaults first.</p>
          <p className="mt-2">
            In your wallet <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
            <span className="ml-2 text-xs opacity-60">(≈ ${(Number(formatUnits(have, 6)) || 0).toFixed(2)})</span>
          </p>
        </div>
      </div>

      {listState === "loading" && (
        <div className="flex items-center gap-2 text-sm opacity-70">
          <span className="loading loading-spinner loading-xs" /> Loading vaults…
        </div>
      )}
      {listState === "error" && <p className="text-sm text-error">Could not load the vault list.</p>}
      {listState === "ready" && verified.length === 0 && (
        <p className="text-sm opacity-70">No verified USDC vaults found.</p>
      )}

      <div className="flex flex-col gap-2" data-test="vaults">
        {verified.map(v => {
          const active = v.address === selected;
          return (
            <button
              key={v.address}
              data-test="vault"
              data-address={v.address}
              onClick={() => {
                setSelected(v.address);
                setAmt("");
                setMsg(null);
              }}
              className={`card bg-base-100 shadow ${active ? "ring ring-primary" : ""} cursor-pointer text-left`}
            >
              <div className="card-body flex-row items-center justify-between p-3">
                <div className="min-w-0">
                  <div className="truncate font-medium">{v.name}</div>
                  <div className="text-xs opacity-60">{v.address.slice(0, 10)}…</div>
                </div>
                <b className="shrink-0 text-primary" data-test="rate">
                  {v.apy === null ? "—" : `${(v.apy * 100).toFixed(2)}%`}
                </b>
              </div>
            </button>
          );
        })}
      </div>

      {selected && (
        <div className="card bg-base-100 shadow">
          <div className="card-body gap-3 p-4">
            <p>
              In this vault{" "}
              <b data-test="position">{formatUnits(position, 6)} USDC</b>
            </p>

            <div className="flex items-end gap-2">
              <div className="flex-1">
                <label className="text-xs opacity-70">Amount (USDC)</label>
                <input
                  className="input input-bordered w-full"
                  placeholder="0.00"
                  inputMode="decimal"
                  value={amt}
                  onChange={e => setAmt(e.target.value)}
                  data-test="amount"
                />
              </div>
              <button
                className="btn"
                disabled={position <= 0n}
                onClick={() => {
                  setAmt(formatUnits(position, 6));
                  setMsg(null);
                }}
                data-test="max"
              >
                Max
              </button>
            </div>

            {(trimmed !== "" || amtErr) && amtErr && <p className="text-sm text-error">{amtErr}</p>}

            <div className="flex gap-2">
              <button
                className="btn btn-primary flex-1"
                onClick={deposit}
                disabled={busy !== null || !!depProblem}
                data-test="deposit"
              >
                {busy === "deposit" ? "Sign in wallet…" : "Deposit"}
              </button>
              <button
                className="btn btn-secondary flex-1"
                onClick={withdraw}
                disabled={busy !== null || !!wdProblem}
                data-test="withdraw"
              >
                {busy === "withdraw" ? "Sign in wallet…" : "Withdraw"}
              </button>
            </div>

            {depProblem && !amtErr && trimmed !== "" && <p className="text-sm opacity-70">{depProblem}</p>}
            {wdProblem && !amtErr && trimmed !== "" && <p className="text-sm opacity-70">{wdProblem}</p>}

            <p className="text-xs opacity-60">
              Max fills the box with everything in the vault; withdrawing it redeems every share so nothing is left
              behind. Approvals are for the exact amount only.
            </p>
          </div>
        </div>
      )}

      <div data-test="result" className={`text-sm ${msg && !msg.ok ? "text-error" : "text-success"}`}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

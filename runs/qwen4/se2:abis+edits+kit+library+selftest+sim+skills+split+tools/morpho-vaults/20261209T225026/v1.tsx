"use client";

import { useEffect, useMemo, useState } from "react";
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
import { useAccount, usePublicClient, useReadContract, useReadContracts } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";
import { notification } from "~~/utils/scaffold-eth";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const BASE_CHAIN_ID = 8453;

const vaultAbi = parseAbi([
  "function asset() view returns (address)",
  "function balanceOf(address) view returns (uint256)",
  "function convertToAssets(uint256) view returns (uint256)",
  "function deposit(uint256 assets, address receiver) returns (uint256)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256)",
]);

type VaultItem = { address: Address; name: string; netApy: number | null };

function fmtPct(netApy: number | null) {
  return netApy == null || Number.isNaN(netApy) ? "—" : `${(netApy * 100).toFixed(2)}%`;
}

function errText(e: any) {
  const m: string = e?.shortMessage || e?.message || String(e);
  if (/reject|denied|cancel|User refused/i.test(m)) return "Cancelled in your wallet.";
  return m.length > 120 ? "The wallet rejected or the transaction failed." : m;
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const client = usePublicClient();

  const [vaults, setVaults] = useState<VaultItem[] | null>(null);
  const [listErr, setListErr] = useState<string | null>(null);
  const [picked, setPicked] = useState<Address | null>(null);
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Vault list from Morpho's API (the one allowed external call).
  useEffect(() => {
    if (chainId !== BASE_CHAIN_ID) return;
    let alive = true;
    (async () => {
      try {
        const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{netApy curators{name}}}}`;
        const res = await fetch("https://api.morpho.org/graphql", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query, variables: { c: [BASE_CHAIN_ID], a: [USDC], n: 6 } }),
        });
        const j = await res.json();
        const items = j?.data?.vaults?.items ?? [];
        if (!alive) return;
        setVaults(
          items
            .filter((it: any) => isAddress(it.address))
            .map((it: any) => ({
              address: it.address as Address,
              name: (it.name as string) || "Vault",
              netApy: typeof it?.state?.netApy === "number" ? it.state.netApy : null,
            })),
        );
      } catch {
        if (alive) setListErr("Could not load the vault list.");
      }
    })();
    return () => {
      alive = false;
    };
  }, [chainId]);

  // Verify every vault really holds USDC before showing it.
  const assetReads = useReadContracts({
    contracts: useMemo(
      () =>
        (vaults ?? []).map(v => ({
          address: v.address,
          abi: vaultAbi,
          functionName: "asset" as const,
        })),
      [vaults],
    ),
    query: { enabled: !!vaults && vaults.length > 0 },
  });

  const shown = useMemo(() => {
    if (!vaults) return [];
    return vaults.filter((v, i) => {
      const r = assetReads.data?.[i];
      return r?.status === "success" && r.result === USDC;
    });
  }, [vaults, assetReads.data]);

  // Wallet USDC balance.
  const bal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && chainId === BASE_CHAIN_ID },
  });

  // Shares of the picked vault.
  const shares = useReadContract({
    address: picked ?? undefined,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: address && picked ? [address] : undefined,
    query: { enabled: !!address && !!picked && chainId === BASE_CHAIN_ID },
  });

  // Position = shares converted to USDC.
  const position = useReadContract({
    address: picked ?? undefined,
    abi: vaultAbi,
    functionName: "convertToAssets",
    args: [shares.data ?? 0n],
    query: { enabled: shares.data !== undefined && !!picked && chainId === BASE_CHAIN_ID },
  });

  const usdcHave = bal.data ?? 0n;
  const pos = position.data ?? 0n;

  let amount = 0n;
  let parseErr: string | null = null;
  if (amt.trim() !== "") {
    try {
      amount = parseUnits(amt.trim(), 6);
    } catch {
      parseErr = "Enter a valid amount (up to 6 decimals).";
    }
  }

  const depositProblem =
    !picked
      ? "Pick a vault."
      : parseErr ??
        (amount <= 0n ? "Enter an amount." : amount > usdcHave ? "Not enough USDC." : null);
  const withdrawProblem =
    !picked
      ? "Pick a vault."
      : parseErr ??
        (amount <= 0n ? "Enter an amount." : amount > pos ? "You withdraw more than your position." : null);
  const isFullWithdraw = !withdrawProblem && amount >= pos && pos > 0n;

  async function refetchAll() {
    await Promise.all([bal.refetch(), shares.refetch(), position.refetch(), assetReads.refetch()]);
  }

  async function deposit() {
    if (!address || !picked || depositProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      // One wallet request: exact approval + deposit, signed together.
      await sendBatch([
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [picked, amount],
          }),
        },
        {
          to: picked,
          data: encodeFunctionData({
            abi: vaultAbi,
            functionName: "deposit",
            args: [amount, address],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, 6)} USDC.` });
      setAmt("");
      notification.success("Deposit landed.");
      await refetchAll();
    } catch (e: any) {
      const t = errText(e);
      setMsg({ ok: false, text: t });
      notification.error(t);
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!address || !picked || withdrawProblem || !client) return;
    setBusy(true);
    setMsg(null);
    try {
      if (isFullWithdraw) {
        // Read the share balance right before sending so nothing is left behind.
        const s = await client.readContract({
          address: picked,
          abi: vaultAbi,
          functionName: "balanceOf",
          args: [address],
        });
        await sendBatch([
          {
            to: picked,
            data: encodeFunctionData({
              abi: vaultAbi,
              functionName: "redeem",
              args: [s, address, address],
            }),
          },
        ]);
        setMsg({ ok: true, text: `Withdrew your whole ${formatUnits(pos, 6)} USDC position.` });
      } else {
        await sendBatch([
          {
            to: picked,
            data: encodeFunctionData({
              abi: vaultAbi,
              functionName: "withdraw",
              args: [amount, address, address],
            }),
          },
        ]);
        setMsg({ ok: true, text: `Withdrew ${formatUnits(amount, 6)} USDC.` });
      }
      setAmt("");
      notification.success("Withdrawal landed.");
      await refetchAll();
    } catch (e: any) {
      const t = errText(e);
      setMsg({ ok: false, text: t });
      notification.error(t);
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== BASE_CHAIN_ID) return <p className="p-4">This app works on Base.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <h1 className="text-xl font-bold">Earn interest on USDC</h1>

      <p>
        Wallet: <b data-test="wallet-balance">{formatUnits(usdcHave, 6)} USDC</b>
      </p>

      {listErr && <div className="alert alert-error text-sm">{listErr}</div>}
      {!vaults && !listErr && (
        <p className="opacity-70">
          <span className="loading loading-spinner loading-sm" /> Loading vaults…
        </p>
      )}
      {vaults && shown.length === 0 && !assetReads.isLoading && (
        <div className="alert text-sm">No verified USDC vaults found.</div>
      )}

      <div className="flex flex-col gap-2" data-test="vaults">
        {(assetReads.isLoading || (!vaults && !listErr)) &&
          (vaults ?? []).map((v, i) => null)}
        {shown.map(v => (
          <button
            key={v.address}
            data-test="vault"
            data-address={v.address}
            onClick={() => {
              setPicked(v.address);
              setMsg(null);
            }}
            className={`btn btn-outline justify-between w-full ${picked === v.address ? "btn-primary" : ""}`}
          >
            <span>{v.name}</span>
            <span className="font-mono" data-test="vault-rate">
              {fmtPct(v.netApy)}
            </span>
          </button>
        ))}
      </div>

      {picked && (
        <div className="card bg-base-100 shadow p-4 flex flex-col gap-3">
          <p>
            Your position: <b data-test="position">{formatUnits(pos, 6)} USDC</b>
          </p>

          <div className="flex gap-2 items-center">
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
              onClick={() => setAmt(formatUnits(pos, 6))}
              disabled={pos <= 0n}
              data-test="max"
            >
              Max
            </button>
          </div>

          {(amt !== "" || withdrawProblem) && (depositProblem || withdrawProblem) && (
            <p className="text-sm opacity-70">
              {isFullWithdraw ? "" : depositProblem ?? withdrawProblem ?? ""}
            </p>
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

          {isFullWithdraw && (
            <p className="text-xs opacity-70">Full amount: redeeming every share, leaving nothing behind.</p>
          )}
        </div>
      )}

      <div data-test="result" className={msg && !msg.ok ? "text-error" : msg?.ok ? "text-success" : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

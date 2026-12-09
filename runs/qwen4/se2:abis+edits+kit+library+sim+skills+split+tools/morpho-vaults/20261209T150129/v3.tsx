"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  erc20Abi,
  formatUnits,
  isAddress,
  parseAbi,
  parseUnits,
} from "viem";
import { useAccount, usePublicClient, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";
import { notification } from "~~/utils/scaffold-eth";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const BASE_CHAIN_ID = 8453;
const USDC_DECIMALS = 6;

const erc4626Abi = parseAbi([
  "function asset() view returns (address)",
  "function balanceOf(address) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)",
]);

type VaultItem = { address: Address; name: string; apy: number | null; usd: number };

const QUERY = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy}}}}`;

function rate(apy: number | null) {
  if (apy === null || !isFinite(apy)) return "—";
  return `${(apy * 100).toFixed(2)}%`;
}

function usd(n: number | null) {
  if (n === null || !isFinite(n)) return "—";
  return `$${n.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

function why(e: unknown) {
  const m = (e as any)?.shortMessage ?? (e as any)?.message ?? "";
  if (/reject|denied|cancel|user denied/i.test(m)) return "Cancelled in the wallet.";
  return m || "The transaction failed.";
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [raw, setRaw] = useState<VaultItem[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  const [picking, setPicking] = useState(true);
  const [picked, setPicked] = useState<Address | null>(null);
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  /* ---------- vault list from Morpho's API ---------- */
  useEffect(() => {
    if (chainId !== BASE_CHAIN_ID) return;
    let dead = false;
    (async () => {
      setPicking(true);
      setListError(null);
      try {
        const res = await fetch("https://api.morpho.org/graphql", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            query: QUERY,
            variables: { c: [BASE_CHAIN_ID], a: [USDC.toLowerCase()], n: 6 },
          }),
        });
        const json = await res.json();
        const items = json?.data?.vaults?.items ?? [];
        if (dead) return;
        setRaw(
          items
            .filter((i: any) => isAddress(i.address))
            .map((i: any) => ({
              address: i.address as Address,
              name: String(i.name ?? "Vault"),
              apy: typeof i.state?.netApy === "number" ? i.state.netApy : null,
              usd: typeof i.state?.totalAssetsUsd === "number" ? i.state.totalAssetsUsd : null,
            })),
        );
      } catch (e) {
        if (!dead) setListError("Could not load vaults.");
      } finally {
        if (!dead) setPicking(false);
      }
    })();
    return () => {
      dead = true;
    };
  }, [chainId]);

  /* ---------- on-chain check, one at a time: the vault must exist and take USDC ----------
     An address the API returns may hold nothing on Base. A wagmi useReadContracts batch for
     all of them at once logs a failed read per missing contract (and the wallet's SDK surfaces
     it), so the checks are done imperatively through the public client instead: getBytecode
     first (missing code returns "0x", not a throw), then asset() only where code exists.
     Nothing unreadable ever reaches a hook. */
  const [checked, setChecked] = useState<Address[] | null>(null);

  useEffect(() => {
    if (chainId !== BASE_CHAIN_ID || raw.length === 0 || !publicClient) return;
    let dead = false;
    setChecked(null);
    (async () => {
      const ok: Address[] = [];
      for (const v of raw) {
        try {
          const code = await publicClient.getBytecode({ address: v.address });
          if (!code || code === "0x") continue; // no contract here
          const asset = (await publicClient.readContract({
            address: v.address,
            abi: erc4626Abi,
            functionName: "asset",
          })) as Address;
          if (asset.toLowerCase() === USDC.toLowerCase()) ok.push(v.address);
        } catch {
          // not a USDC vault or unreadable: leave it off the list
        }
      }
      if (!dead) setChecked(ok);
    })();
    return () => {
      dead = true;
    };
  }, [raw, publicClient, chainId]);

  const vaults = useMemo(
    () => (checked === null ? [] : raw.filter(v => checked.includes(v.address))),
    [raw, checked],
  );

  /* ---------- reads (only the picked, code-verified vault goes into a hook) ---------- */
  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && chainId === BASE_CHAIN_ID },
  });

  const shares = useReadContract({
    address: picked ?? undefined,
    abi: erc4626Abi,
    functionName: "balanceOf",
    args: address && picked ? [address] : undefined,
    query: { enabled: !!address && !!picked && chainId === BASE_CHAIN_ID },
  });

  const position = useReadContract({
    address: picked ?? undefined,
    abi: erc4626Abi,
    functionName: "convertToAssets",
    args: shares.data !== undefined && picked ? [shares.data] : undefined,
    query: { enabled: !!picked && shares.data !== undefined && chainId === BASE_CHAIN_ID },
  });

  const allowance = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "allowance",
    args: address && picked ? [address, picked] : undefined,
    query: { enabled: !!address && !!picked && chainId === BASE_CHAIN_ID },
  });

  const have = usdc.data ?? 0n;
  const pos = position.data ?? 0n;
  const allowed = allowance.data ?? 0n;

  /* ---------- amount parsing (string only, never floats) ---------- */
  let amount = 0n;
  let amountError: string | null = null;
  if (amt.trim() === "") amountError = null;
  else if (!/^\d+(\.\d{1,6})?$/.test(amt.trim())) amountError = "Numbers only, up to 6 decimals.";
  else {
    try {
      amount = parseUnits(amt.trim(), USDC_DECIMALS);
    } catch {
      amountError = "Enter a valid USDC amount.";
    }
  }

  const depositProblem = !picked
    ? "Pick a vault."
    : amountError
      ? amountError
      : amount <= 0n
        ? "Enter an amount."
        : amount > have
          ? "Not enough USDC in the wallet."
          : null;

  const withdrawProblem = !picked
    ? "Pick a vault."
    : amountError
      ? amountError
      : amount <= 0n
        ? "Enter an amount."
        : amount > pos
          ? "More than your position."
          : null;

  const refresh = useCallback(async () => {
    await Promise.all([usdc.refetch(), shares.refetch(), allowance.refetch()]);
    await position.refetch();
  }, [usdc, shares, allowance, position]);

  function max() {
    if (!picked || pos <= 0n) return;
    setAmt(formatUnits(pos, USDC_DECIMALS)); // floor to 6 dp, never above the position
    setMsg(null);
  }

  async function doDeposit() {
    if (!picked || !address || depositProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      if (allowed < amount) {
        const need = amount - allowed; // exact amount only, never unlimited
        await writeTx(() =>
          writeContractAsync({
            address: USDC,
            abi: erc20Abi,
            functionName: "approve",
            args: [picked, need],
          }),
        );
        await allowance.refetch();
      }
      await writeTx(() =>
        writeContractAsync({
          address: picked,
          abi: erc4626Abi,
          functionName: "deposit",
          args: [amount, address],
        }),
      );
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, USDC_DECIMALS)} USDC.` });
      notification.success("Deposited");
      setAmt("");
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: why(e) });
      notification.error(why(e));
    } finally {
      setBusy(false);
    }
  }

  async function doWithdraw() {
    if (!picked || !address || withdrawProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      if (amount >= pos) {
        // leave nothing behind: redeem the whole share balance, read just before sending
        const live = await publicClient!.readContract({
          address: picked,
          abi: erc4626Abi,
          functionName: "balanceOf",
          args: [address],
        });
        if (live === 0n) throw new Error("Nothing to withdraw.");
        await writeTx(() =>
          writeContractAsync({
            address: picked,
            abi: erc4626Abi,
            functionName: "redeem",
            args: [live, address, address],
          }),
        );
        setMsg({ ok: true, text: "Withdrew your whole position." });
      } else {
        await writeTx(() =>
          writeContractAsync({
            address: picked,
            abi: erc4626Abi,
            functionName: "withdraw",
            args: [amount, address, address],
          }),
        );
        setMsg({ ok: true, text: `Withdrew ${formatUnits(amount, USDC_DECIMALS)} USDC.` });
      }
      notification.success("Withdrawn");
      setAmt("");
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: why(e) });
      notification.error(why(e));
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== BASE_CHAIN_ID) return <p className="p-4">This app works on Base.</p>;

  const shown = (amt || msg) && (depositProblem || withdrawProblem);

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-4 p-4">
      <div className="stats stats-vertical bg-base-200 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title">Wallet</div>
          <b data-test="wallet-balance" className="stat-value text-lg">
            {formatUnits(have, USDC_DECIMALS)} USDC
          </b>
          <div className="stat-desc">≈ ${formatUnits(have, USDC_DECIMALS)} USDC</div>
        </div>
        <div className="stat">
          <div className="stat-title">In vault</div>
          <b data-test="position" className="stat-value text-lg">
            {picked && position.data !== undefined ? formatUnits(pos, USDC_DECIMALS) : "—"}
            {picked && position.data !== undefined ? " USDC" : ""}
          </b>
          <div className="stat-desc">{picked ? "deposited there" : "no vault picked"}</div>
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body p-4">
          <h2 className="card-title text-base">Biggest USDC vaults on Base</h2>
          {(picking || (raw.length > 0 && checked === null)) && (
            <span className="loading loading-spinner loading-sm" />
          )}
          {listError && <p className="text-sm text-error">{listError}</p>}
          {!picking && !listError && checked !== null && vaults.length === 0 && (
            <p className="text-sm opacity-70">No verified USDC vaults found.</p>
          )}
          <ul className="flex flex-col gap-2">
            {vaults.map(v => (
              <li key={v.address}>
                <button
                  data-test="vault"
                  data-address={v.address}
                  onClick={() => {
                    setPicked(v.address);
                    setAmt("");
                    setMsg(null);
                  }}
                  className={`btn w-full justify-between ${picked?.toLowerCase() === v.address.toLowerCase() ? "btn-primary" : "btn-ghost border border-base-300"}`}
                >
                  <span className="flex flex-col items-start text-left">
                    <b>{rate(v.apy)}</b>
                    <span className="text-xs font-normal opacity-80">
                      {v.name} · {usd(v.usd)}
                    </span>
                  </span>
                  <span className="text-xs font-normal">{picked?.toLowerCase() === v.address.toLowerCase() ? "picked" : "apy"}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {picked && (
        <div className="card bg-base-100 shadow">
          <div className="card-body gap-3 p-4">
            <h2 className="card-title text-base">Amount (USDC)</h2>
            <input
              className="input input-bordered w-full"
              inputMode="decimal"
              placeholder="0.00"
              value={amt}
              onChange={e => setAmt(e.target.value)}
              data-test="amount"
            />
            <div className="flex items-center gap-2">
              <button className="btn btn-sm" onClick={max} disabled={pos <= 0n} data-test="max">
                Max
              </button>
              <span className="text-xs opacity-70">Max fills everything in the vault</span>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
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
                disabled={busy || !!withdrawProblem || pos <= 0n}
                data-test="withdraw"
              >
                Withdraw
              </button>
            </div>
            {shown && !busy && (
              <p className="text-sm opacity-80">{(depositProblem || withdrawProblem) as string}</p>
            )}
            <p className="text-xs opacity-60">
              Allowed by this vault: {formatUnits(allowed, USDC_DECIMALS)} USDC
            </p>
          </div>
        </div>
      )}

      <div data-test="result" className={msg && !msg.ok ? "alert alert-error text-sm" : "alert alert-success text-sm"}>
        {msg?.text ?? ""}
      </div>
    </div>
  );
};

export default Home;

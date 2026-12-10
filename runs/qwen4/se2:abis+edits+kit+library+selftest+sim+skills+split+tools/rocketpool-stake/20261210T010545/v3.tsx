"use client";

import { useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  formatUnits,
  keccak256,
  parseAbi,
  parseUnits,
  toBytes,
  zeroAddress,
} from "viem";
import { useAccount, useBalance, useReadContract, useReadContracts, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

/* Rocket Pool on Ethereum mainnet (chain 1).

   rETH's token address is NOT hard-coded: it is read at runtime from Rocket
   Storage (the contract that holds Rocket Pool's addresses), keyed by the
   keccak of the storage key name. */

const ROCKET_STORAGE: Address = "0x6816184f231aa6af7f959d99ec0ace5731ab33f0";
const DEPOSIT_POOL: Address = "0xce15294273cfb9d9b628f4d61636623decdf4fdc";
const ETH_USD_FEED: Address = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419";

const RETH_KEY_CANDIDATES = [
  "rETH_token",
  "reth_token",
  "rEthToken",
  "rETH",
  "RETH",
  "rocketTokenRETH",
  "rEth",
];

const storageAbi = parseAbi([
  "function getAddress(bytes32) view returns (address)",
  "function kcck256str(string) pure returns (bytes32)",
]);

const rethAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function getEthValue(uint256) view returns (uint256)",
]);

const poolAbi = parseAbi([
  "function deposit() payable",
  "function getMaximumDepositAmount() view returns (uint256)",
]);

const feedAbi = parseAbi([
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)",
]);

/** Fixed-decimal formatter using only bigint maths (no floats anywhere). */
function fixed(value: bigint, decimals: number, places: number): string {
  if (decimals <= places) {
    const scaled = value * 10n ** BigInt(places - decimals);
    return `${scaled}`.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  const factor = 10n ** BigInt(decimals - places);
  const whole = (value / factor).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = (value % factor).toString().padStart(places, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const onMainnet = chainId === 1;

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  /* ---- resolve the rETH token address from Rocket Storage ---- */
  const storageCalls = useMemo(
    () =>
      RETH_KEY_CANDIDATES.map(k => ({
        address: ROCKET_STORAGE,
        abi: storageAbi,
        functionName: "getAddress" as const,
        args: [keccak256(toBytes(k))] as const,
      })),
    [],
  );

  const storage = useReadContracts({
    contracts: storageCalls,
    query: { enabled: !!address && onMainnet },
  });

  const reth = useMemo(() => {
    const data = storage.data;
    if (!data) return undefined;
    for (let i = 0; i < data.length; i++) {
      const r = data[i];
      if (r.status === "success" && r.result && r.result !== zeroAddress) return r.result as Address;
    }
    return undefined;
  }, [storage.data]);

  /* ---- rETH: balance, decimals, symbol, exchange rate ---- */
  const rethCalls = useMemo(
    () =>
      reth && address
        ? [
            { address: reth, abi: rethAbi, functionName: "balanceOf" as const, args: [address] as const },
            { address: reth, abi: rethAbi, functionName: "decimals" as const },
            { address: reth, abi: rethAbi, functionName: "symbol" as const },
            { address: reth, abi: rethAbi, functionName: "getEthValue" as const, args: [10n ** 18n] as const },
          ]
        : [],
    [reth, address],
  );

  const rethReads = useReadContracts({
    contracts: rethCalls,
    query: { enabled: !!reth && !!address && onMainnet },
  });

  const rethBalance = rethReads.data?.[0]?.status === "success" ? (rethReads.data[0].result as bigint) : undefined;
  const rethDecimals = rethReads.data?.[1]?.status === "success" ? Number(rethReads.data[1].result) : 18;
  const rethSymbol = rethReads.data?.[2]?.status === "success" ? (rethReads.data[2].result as string) : "rETH";
  const rateRead = rethReads.data?.[3];
  const rateWei = rateRead?.status === "success" ? (rateRead.result as bigint) : undefined;
  const rateKnown = rateWei !== undefined && rateWei > 0n;
  const ethPerRethUnit = rateKnown ? (rateWei as bigint) : 10n ** 18n; // 1:1 fallback, labelled below

  /* ---- ETH balance and the pool's cap ---- */
  const eth = useBalance({ address, query: { enabled: !!address && onMainnet } });
  const ethWei = eth.data?.value ?? 0n;

  const maxDep = useReadContract({
    address: DEPOSIT_POOL,
    abi: poolAbi,
    functionName: "getMaximumDepositAmount",
    query: { enabled: !!address && onMainnet },
  });

  /* ---- ETH price for fiat context ---- */
  const feed = useReadContracts({
    contracts: useMemo(
      () => [
        { address: ETH_USD_FEED, abi: feedAbi, functionName: "decimals" as const },
        { address: ETH_USD_FEED, abi: feedAbi, functionName: "latestRoundData" as const },
      ],
      [],
    ),
    query: { enabled: !!address && onMainnet },
  });

  let usdPerEth: bigint | undefined; // 18 decimals
  if (feed.data?.[0]?.status === "success" && feed.data?.[1]?.status === "success") {
    const fd = Number(feed.data[0].result);
    const round = feed.data[1].result as unknown as [unknown, bigint, ...unknown[]];
    const answer = round[1];
    if (answer > 0n && fd <= 18) usdPerEth = answer * 10n ** BigInt(18 - fd);
  }
  const balanceUsd = usdPerEth !== undefined ? (ethWei * usdPerEth) / 10n ** 18n : undefined;

  /* ---- amount maths (string → bigint, never floats) ---- */
  let amount = 0n;
  try {
    amount = parseUnits(amt.trim(), 18);
  } catch {
    amount = 0n;
  }

  let receive = 0n;
  if (amount > 0n && ethPerRethUnit > 0n) receive = (amount * 10n ** BigInt(rethDecimals)) / ethPerRethUnit;

  const maxAllowed = maxDep.data && maxDep.data > 0n ? (maxDep.data as bigint) : undefined;

  let problem: string | null = null;
  if (!amt.trim()) problem = "Enter an amount of ETH.";
  else if (amount === 0n) problem = "That is not a valid amount.";
  else if (amount > ethWei) problem = "Not enough ETH in this wallet.";
  else if (maxAllowed !== undefined && amount > maxAllowed)
    problem = `Too large. The pool takes at most ${fixed(maxAllowed, 18, 6)} ETH per deposit.`;

  const refetchAll = async () => {
    await Promise.all([
      eth.refetch(),
      rethReads.refetch(),
      maxDep.refetch(),
      storage.refetch(),
      feed.refetch(),
    ]);
  };

  async function stake() {
    if (!address || problem || !onMainnet) return;
    setBusy(true);
    setMsg(null);
    try {
      await writeTx(() =>
        writeContractAsync({
          address: DEPOSIT_POOL,
          abi: poolAbi,
          functionName: "deposit",
          value: amount,
        }),
      );
      setMsg({
        ok: true,
        text: `Staked ${amt.trim()} ETH. It is queued with the deposit contract — rETH arrives when it is minted.`,
      });
      setAmt("");
    } catch (e: any) {
      const text = e?.shortMessage ?? e?.message ?? "The transaction failed.";
      setMsg({
        ok: false,
        text: /reject|denied|cancel|user denied/i.test(text) ? "Cancelled — nothing was sent." : text,
      });
    } finally {
      await refetchAll().catch(() => {});
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onMainnet) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="max-w-md mx-auto w-full p-4 flex flex-col gap-4">
      <div className="card bg-base-100 shadow p-4">
        <h2 className="font-semibold mb-2">Your balances</h2>
        <p>
          <b data-test="eth-balance">{fixed(ethWei, 18, 6)} ETH</b>
          {balanceUsd !== undefined && (
            <span className="ml-2 text-sm opacity-70">≈ ${fixed(balanceUsd, 18, 2)}</span>
          )}
        </p>
        {reth ? (
          <p className="mt-1">
            <b data-test="reth-balance">{fixed(rethBalance ?? 0n, rethDecimals, 6)} {rethSymbol}</b>
          </p>
        ) : (
          <p className="mt-1 text-sm opacity-70">rETH balance unavailable.</p>
        )}
        <p className="mt-2 text-sm">
          Rate:{" "}
          <b data-test="rate">
            {fixed(ethPerRethUnit, 18, 6)} ETH per 1 {rethSymbol}
          </b>
          {!rateKnown && <span className="ml-1 opacity-70">(rate read failed — assuming 1:1)</span>}
        </p>
        {maxAllowed !== undefined && (
          <p className="text-sm opacity-70 mt-1">Pool maximum per deposit: {fixed(maxAllowed, 18, 6)} ETH</p>
        )}
      </div>

      <div className="card bg-base-100 shadow p-4 flex flex-col gap-3">
        <h2 className="font-semibold">Stake ETH</h2>
        <label className="text-sm opacity-70" htmlFor="amt">
          Amount (ETH)
        </label>
        <input
          id="amt"
          className="input input-bordered w-full"
          placeholder="1.0"
          inputMode="decimal"
          value={amt}
          onChange={e => setAmt(e.target.value)}
          data-test="amount"
        />
        <div className="flex items-center justify-between">
          <span className="text-sm opacity-70">You receive</span>
          <b data-test="receive">
            {fixed(receive, rethDecimals, 6)} {rethSymbol}
          </b>
        </div>
        <button className="btn btn-primary" onClick={stake} disabled={busy || !!problem} data-test="stake">
          {busy ? (
            <>
              <span className="loading loading-spinner loading-xs" /> Sign in your wallet…
            </>
          ) : (
            "Stake ETH"
          )}
        </button>
        {problem && amt.trim() !== "" && <p className="text-sm text-error">{problem}</p>}
      </div>

      <div data-test="result" className={msg && !msg.ok ? "alert alert-error text-sm" : "alert alert-success text-sm"}>
        {msg ? msg.text : ""}
      </div>
    </div>
  );
};

export default Home;

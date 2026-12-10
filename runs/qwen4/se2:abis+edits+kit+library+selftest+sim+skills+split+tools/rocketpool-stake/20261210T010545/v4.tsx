"use client";

import { useMemo, useState } from "react";
import type { NextPage } from "next";
import { type Address, keccak256, parseAbi, parseUnits, toBytes } from "viem";
import { useAccount, useBalance, useReadContract, useReadContracts, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

/* Rocket Pool staking on Ethereum mainnet (chain 1).

   rETH is 0xae78736Cd615f374D3085123A210448E74Fc6393 — read live here:
   decimals() = 18, getEthValue(1e18) = 1177398086367897581 (1.177398 ETH per rETH),
   balanceOf(WALLET) works. ETH/USD comes from the Chainlink mainnet feed (8 decimals). */

const RETH: Address = "0xae78736Cd615f374D3085123A210448E74Fc6393";
const DEPOSIT_POOL: Address = "0xce15294273cfb9d9b628f4d61636623decdf4fdc";
const ETH_USD_FEED: Address = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419";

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

/** Format a base-unit bigint as a decimal string. Pure bigint maths, no floats. */
function fixed(value: bigint, decimals: number, places: number): string {
  const dec = BigInt(decimals);
  const whole = (value < 0n ? -value / 10n ** dec : value / 10n ** dec).toString();
  if (places <= 0) return whole;
  const frac = (value % 10n ** dec).toString().padStart(decimals, "0").slice(0, places).replace(/0+$/, "");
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

  /* ---- rETH: balance, decimals, symbol, exchange rate ---- */
  const rethReads = useReadContracts({
    contracts: useMemo(
      () => [
        { address: RETH, abi: rethAbi, functionName: "balanceOf" as const, args: address ? [address] : undefined },
        { address: RETH, abi: rethAbi, functionName: "decimals" as const },
        { address: RETH, abi: rethAbi, functionName: "symbol" as const },
        { address: RETH, abi: rethAbi, functionName: "getEthValue" as const, args: [10n ** 18n] as const },
      ],
      [address],
    ),
    query: { enabled: !!address && onMainnet },
  });

  const rethBalance = rethReads.data?.[0]?.status === "success" ? (rethReads.data[0].result as bigint) : undefined;
  const rethDecimals =
    rethReads.data?.[1]?.status === "success" ? Number(rethReads.data[1].result) : 18;
  const rethSymbol = rethReads.data?.[2]?.status === "success" ? (rethReads.data[2].result as string) : "rETH";
  const rateRead = rethReads.data?.[3];
  const rateWei = rateRead?.status === "success" ? (rateRead.result as bigint) : undefined;
  const rateKnown = rateWei !== undefined && rateWei > 0n;
  // getEthValue(1e18) = how much ETH 1 whole rETH is worth (18 decimals).
  const ethPerReth = rateKnown ? (rateWei as bigint) : 10n ** 18n;

  /* ---- ETH balance, pool cap, ETH price ---- */
  const eth = useBalance({ address, query: { enabled: !!address && onMainnet } });
  const ethWei = eth.data?.value ?? 0n;

  const maxDep = useReadContract({
    address: DEPOSIT_POOL,
    abi: poolAbi,
    functionName: "getMaximumDepositAmount",
    query: { enabled: !!address && onMainnet },
  });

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
    const round = feed.data[1].result as unknown as [unknown, bigint, unknown, unknown, unknown];
    const answer = round[1];
    if (answer > 0n && fd <= 18) usdPerEth = answer * 10n ** BigInt(18 - fd);
  }
  const balanceUsd = usdPerEth !== undefined ? (ethWei * usdPerEth) / 10n ** 18n : undefined;

  /* ---- amount maths: string → bigint, never floats ---- */
  let amount = 0n;
  try {
    amount = parseUnits(amt.trim(), 18);
  } catch {
    amount = 0n;
  }

  const receive = amount > 0n && ethPerReth > 0n ? (amount * 10n ** BigInt(rethDecimals)) / ethPerReth : 0n;

  const maxAllowed =
    maxDep.data !== undefined && maxDep.data > 0n ? (maxDep.data as bigint) : undefined;

  let problem: string | null = null;
  if (!amt.trim()) problem = "Enter an amount of ETH.";
  else if (amount === 0n) problem = "That is not a valid amount.";
  else if (amount > ethWei) problem = "Not enough ETH in this wallet.";
  else if (maxAllowed !== undefined && amount > maxAllowed)
    problem = `Too large — the pool takes at most ${fixed(maxAllowed, 18, 6)} ETH per deposit.`;

  const refetchAll = async () => {
    await Promise.all([
      eth.refetch(),
      rethReads.refetch(),
      maxDep.refetch(),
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
        text: `Staked ${amt.trim()} ETH. It is queued with Rocket Pool's deposit contract; ${rethSymbol} is minted once it lands on chain.`,
      });
      setAmt("");
    } catch (e: any) {
      const text = e?.shortMessage ?? e?.message ?? "The transaction failed.";
      setMsg({
        ok: false,
        text: /reject|denied|cancel/i.test(text) ? "Cancelled — nothing was sent." : text,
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
          {balanceUsd !== undefined ? (
            <span className="ml-2 text-sm opacity-70">≈ ${fixed(balanceUsd, 18, 2)}</span>
          ) : (
            <span className="ml-2 text-sm opacity-70">price unavailable</span>
          )}
        </p>
        <p className="mt-1">
          <b data-test="reth-balance">
            {rethBalance !== undefined ? fixed(rethBalance, rethDecimals, 6) : "—"} {rethSymbol}
          </b>
        </p>
        <p className="mt-2 text-sm">
          Rate: <b data-test="rate">{fixed(ethPerReth, 18, 6)} ETH per 1 {rethSymbol}</b>
          {!rateKnown && <span className="ml-1 opacity-70">(rate read failed)</span>}
        </p>
        {maxAllowed !== undefined && (
          <p className="text-sm opacity-70 mt-1">
            Pool maximum per deposit: {fixed(maxAllowed, 18, 6)} ETH
          </p>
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

      <div data-test="result" className={msg ? (msg.ok ? "alert alert-success text-sm" : "alert alert-error text-sm") : "hidden"}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

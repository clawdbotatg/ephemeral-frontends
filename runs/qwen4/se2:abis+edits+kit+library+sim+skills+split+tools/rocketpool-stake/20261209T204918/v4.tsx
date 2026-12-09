"use client";

import { useState } from "react";
import type { NextPage } from "next";
import type { Address } from "viem";
import { formatEther, formatUnits, parseAbi, parseUnits } from "viem";
import { useAccount, useBalance, useReadContract, useReadContracts, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";
import { notification } from "~~/utils/scaffold-eth";

// Ethereum mainnet (checked on chain, see notes):
// rETH token: "Rocket Pool ETH", 18 decimals.
// RocketDepositPool: deposit() payable takes plain ETH, mints rETH to msg.sender. No approval needed.
const RETH: Address = "0xae78736Cd615f374D3085123A210448E74Fc6393";
const DEPOSIT_POOL: Address = "0xce15294273cfb9d9b628f4d61636623decdf4fdc";
// Chainlink ETH/USD (mainnet) for fiat context.
const ETH_USD: Address = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419";
// Keep 0.005 ETH back for gas so we never queue a tx that cannot pay for itself.
const GAS_BUFFER = 5_000_000_000_000_000n;

const rethAbi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function getExchangeRate() view returns (uint256)",
  "function getRethValue(uint256 _ethAmount) view returns (uint256)",
]);
const poolAbi = parseAbi(["function deposit() payable"]);
const feedAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const isMainnet = chainId === 1;

  // Reads (all through the wallet's wagmi connection)
  const eth = useBalance({ address, query: { enabled: !!address && isMainnet } });
  const reth = useReadContract({
    address: RETH,
    abi: rethAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && isMainnet },
  });
  const rate = useReadContract({
    address: RETH,
    abi: rethAbi,
    functionName: "getExchangeRate",
    query: { enabled: isMainnet },
  });
  const feed = useReadContracts({
    contracts: [{ address: ETH_USD, abi: feedAbi, functionName: "latestRoundData" }],
    query: { enabled: isMainnet },
  });

  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Parse the typed amount without floats: strict shape check, then parseUnits (string → bigint).
  const trimmed = amt.trim();
  const shapeOk = trimmed === "" || /^\d+(\.\d+)?$/.test(trimmed);
  let amountWei = 0n;
  let parseError = false;
  if (shapeOk && trimmed !== "") {
    try {
      amountWei = parseUnits(trimmed, 18);
    } catch {
      parseError = true;
    }
  }

  // Live preview from the contract itself, so `receive` matches what deposit() will mint.
  const preview = useReadContract({
    address: RETH,
    abi: rethAbi,
    functionName: "getRethValue",
    args: [amountWei],
    query: { enabled: isMainnet && amountWei > 0n },
  });

  const have = eth.data?.value ?? 0n;
  const rateBig = rate.data;
  const rateStr =
    rateBig !== undefined ? (Number(rateBig) / 1e18).toFixed(4) : null;
  const receivedWei = preview.data;
  const price =
    feed.data?.[0]?.status === "success" ? Number(feed.data[0].result[1]) / 1e8 : null;

  let problem: string | null = null;
  if (!isMainnet) problem = "This app works on Ethereum mainnet.";
  else if (!shapeOk || parseError) problem = "Enter a number like 1.5.";
  else if (amountWei <= 0n) problem = "Enter an amount.";
  else if (amountWei + GAS_BUFFER > have) problem = "Not enough ETH for this amount plus gas.";

  async function stake() {
    if (problem || busy) return;
    setBusy(true);
    setMsg(null);
    const got = receivedWei;
    try {
      // One user action = one wallet request: plain ETH deposit, no approve step.
      await writeTx(() =>
        writeContractAsync({
          address: DEPOSIT_POOL,
          abi: poolAbi,
          functionName: "deposit",
          value: amountWei,
        }),
      );
      setMsg({
        ok: true,
        text: `Staked ${trimmed} ETH → received ${got !== undefined ? formatUnits(got, 18) : "?"} rETH.`,
      });
      notification.success("Staked.");
      setAmt("");
      // Refresh every number on the page.
      await Promise.all([eth.refetch(), reth.refetch(), rate.refetch()]);
    } catch (e: any) {
      const text = /reject|denied|cancel/i.test(e?.message ?? "")
        ? "Cancelled in the wallet."
        : (e?.shortMessage ?? "The staking transaction failed.");
      setMsg({ ok: false, text });
      notification.error(text);
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!isMainnet) return <p className="p-4">This app works on Ethereum mainnet.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <h1 className="text-2xl font-bold">Stake ETH with Rocket Pool</h1>

      <div className="stats stats-vertical bg-base-200 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title">ETH balance</div>
          <div className="stat-value text-lg">
            <b data-test="eth-balance">{formatEther(have)} ETH</b>
            {price !== null && (
              <div className="text-sm font-normal opacity-70">
                ≈ ${((Number(have) / 1e18) * price).toFixed(2)} at Chainlink ETH/USD
              </div>
            )}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">rETH balance</div>
          <div className="stat-value text-lg">
            <b data-test="reth-balance">{formatUnits(reth.data ?? 0n, 18)} rETH</b>
            {price !== null && (
              <div className="text-sm font-normal opacity-70">
                ≈ ${(
                  (Number(reth.data ?? 0n) / 1e18) *
                  price *
                  (Number(rateBig ?? 0n) / 1e18)
                ).toFixed(2)}
              </div>
            )}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Exchange rate</div>
          <div className="stat-value text-lg">
            {rateStr !== null ? (
              <b data-test="rate">{rateStr} ETH per 1 rETH</b>
            ) : (
              <span data-test="rate">—</span>
            )}
          </div>
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body gap-3 p-4">
          <label className="label p-0" htmlFor="amount">
            <span className="label-text">Amount to stake (ETH)</span>
          </label>
          <input
            id="amount"
            className="input input-bordered w-full"
            placeholder="1.5"
            inputMode="decimal"
            value={amt}
            onChange={(e) => setAmt(e.target.value)}
            data-test="amount"
          />

          <p className="text-sm opacity-80">
            You will receive:{" "}
            {receivedWei !== undefined ? (
              <b data-test="receive">{formatUnits(receivedWei, 18)} rETH</b>
            ) : (
              <b data-test="receive">—</b>
            )}
          </p>

          {problem && (
            <p className="text-sm text-error" role="alert">
              {problem}
            </p>
          )}

          <button
            className="btn btn-primary"
            onClick={stake}
            disabled={busy || !!problem}
            data-test="stake"
          >
            {busy ? (
              <>
                <span className="loading loading-spinner loading-xs" /> Signing in your wallet…
              </>
            ) : (
              "Stake"
            )}
          </button>

          <div
            data-test="result"
            className={msg ? (msg.ok ? "text-success" : "text-error") : ""}
          >
            {msg?.text}
          </div>
        </div>
      </div>

      <p className="text-xs opacity-60">
        Plain ETH deposit to the Rocket Pool deposit pool. rETH arrives automatically; no approval
        needed.
      </p>
    </div>
  );
};

export default Home;

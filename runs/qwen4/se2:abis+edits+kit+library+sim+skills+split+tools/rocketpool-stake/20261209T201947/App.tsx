"use client";

import { useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  encodeFunctionData,
  formatEther,
  parseAbi,
  parseEther,
} from "viem";
import { useAccount, useBalance, useReadContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

// Ethereum mainnet
const RETH: Address = "0xae78736Cd615f374D3085123A210448E74Fc6393"; // rETH, 18 decimals
const STETH: Address = "0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84"; // Lido stETH (Rocket Pool stakes through Lido)
const ZERO_REFERRAL = "0x0000000000000000000000000000000000000000";

const stETHAbi = parseAbi([
  "function submit(address _referral) payable returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);

const rETHAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function getExchangeRate() view returns (uint256)",
  "function getRethValue(uint256 _ethAmount) view returns (uint256)",
  "function mint(uint256 _ethAmount, address _to)",
]);

const Home: NextPage = () => {
  const { address, chainId } = useAccount();

  const ethBal = useBalance({ address, query: { enabled: !!address } });
  const rethBal = useReadContract({
    address: RETH,
    abi: rETHAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const rate = useReadContract({
    address: RETH,
    abi: rETHAbi,
    functionName: "getExchangeRate",
  });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Whole coins → wei as a string→bigint conversion. Never a float.
  let amountWei = 0n;
  let parseOk = true;
  try {
    if (!/^\d+(\.\d+)?$/.test(amt.trim())) {
      parseOk = false;
    } else {
      amountWei = parseEther(amt.trim());
    }
  } catch {
    parseOk = false;
  }

  const have = ethBal.data?.value ?? 0n;

  const preview = useReadContract({
    address: RETH,
    abi: rETHAbi,
    functionName: "getRethValue",
    args: amountWei > 0n ? [amountWei] : undefined,
    query: { enabled: amountWei > 0n },
  });

  const problem =
    !parseOk || amt.trim() === ""
      ? null // nothing typed yet: no error shown
      : !parseOk
        ? "Enter a number like 0.5."
        : amountWei <= 0n
          ? "Enter an amount."
          : amountWei > have
            ? "Not enough ETH."
            : null;

  const canStake =
    !!address && chainId === 1 && parseOk && amountWei > 0n && amountWei <= have;

  async function stake() {
    if (!address || !canStake) return;
    setBusy(true);
    setMsg(null);
    try {
      // One batch, one signature. Order matters:
      // 1. submit ETH to Lido → stETH shares
      // 2. approve rETH for the exact ETH amount (never unlimited)
      // 3. mint rETH to the wallet
      await sendBatch([
        {
          to: STETH,
          data: encodeFunctionData({
            abi: stETHAbi,
            functionName: "submit",
            args: [ZERO_REFERRAL],
          }),
          value: amountWei,
        },
        {
          to: STETH,
          data: encodeFunctionData({
            abi: stETHAbi,
            functionName: "approve",
            args: [RETH, amountWei],
          }),
        },
        {
          to: RETH,
          data: encodeFunctionData({
            abi: rETHAbi,
            functionName: "mint",
            args: [amountWei, address],
          }),
        },
      ]);
      const got = preview.data;
      setMsg({
        ok: true,
        text: `Staked ${amt.trim()} ETH${got ? ` — about ${formatEther(got)} rETH` : ""}.`,
      });
      setAmt("");
      await Promise.all([
        ethBal.refetch(),
        rethBal.refetch(),
        rate.refetch(),
        preview.refetch(),
      ]);
    } catch (e: any) {
      const m: string = e?.shortMessage ?? e?.message ?? "It failed.";
      setMsg({
        ok: false,
        text: /reject|denied|cancel|user denied/i.test(m)
          ? "Cancelled."
          : `Stake failed: ${m.replace(/^execution reverted.*/i, "the contract refused it")}`,
      });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  const rateVal = rate.data;
  const rethHave = rethBal.data ?? 0n;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <h1 className="text-2xl font-bold">Stake ETH with Rocket Pool</h1>
      <p className="text-sm opacity-70">
        Stake ETH, receive rETH. Your wallet is a Safe — each stake is one
        approval to the wallet.
      </p>

      <div className="stats stats-vertical sm:stats-horizontal shadow bg-base-200 w-full">
        <div className="stat">
          <div className="stat-title">ETH balance</div>
          <div className="stat-value text-lg">
            <b data-test="eth-balance">{formatEther(have)} ETH</b>
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">rETH balance</div>
          <div className="stat-value text-lg">
            <b data-test="reth-balance">{formatEther(rethHave)} rETH</b>
          </div>
        </div>
      </div>

      <div className="card bg-base-100 shadow p-4">
        <div className="flex flex-col gap-3">
          <p>
            Exchange rate:{" "}
            <b data-test="rate">
              {rateVal ? `${formatEther(rateVal)} ETH` : "…"}
            </b>{" "}
            per 1 rETH
          </p>

          <label className="label py-0" htmlFor="amount">
            Amount (ETH)
          </label>
          <input
            id="amount"
            className="input input-bordered w-full"
            placeholder="0.0"
            inputMode="decimal"
            value={amt}
            onChange={e => setAmt(e.target.value)}
            data-test="amount"
          />

          <p>
            You will receive:{" "}
            <b data-test="receive">
              {amountWei > 0n && preview.data
                ? `${formatEther(preview.data)} rETH`
                : "— rETH"}
            </b>
          </p>

          {problem && <p className="text-sm text-error">{problem}</p>}

          <button
            className="btn btn-primary"
            onClick={stake}
            disabled={!canStake || busy}
            data-test="stake"
          >
            {busy ? (
              <>
                <span className="loading loading-spinner loading-sm" />
                Sign in your wallet…
              </>
            ) : (
              "Stake ETH"
            )}
          </button>

          <div
            data-test="result"
            role="status"
            className={msg ? (msg.ok ? "text-success" : "text-error") : ""}
          >
            {msg?.text}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Home;

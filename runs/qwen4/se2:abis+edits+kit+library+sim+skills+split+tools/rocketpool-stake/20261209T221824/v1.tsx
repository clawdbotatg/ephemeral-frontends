"use client";

import { useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  parseAbi,
  parseUnits,
} from "viem";
import { useAccount, useBalance, useReadContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

// Ethereum mainnet (chain 1)
const RETH: Address = "0xae78736Cd615f374D3085123A210448E74Fc6393"; // rETH token, 18 decimals
const DEPOSIT_POOL: Address = "0xce15294273cfb9d9b628f4d61636623decdf4fdc"; // Rocket Pool deposit pool, deposit() payable
const SECURITY_MODULE: Address = "0x39bb5d491e98a44d1bfe8047a737a81e296a63e0"; // Rocket Pool DepositSecurityModule

const rethAbi = parseAbi([
  "function getExchangeRate() view returns (uint256)", // wei of ETH per 1 rETH (18 decimals)
  "function getEthValue(uint256 rEthAmount) view returns (uint256 ethAmount)",
]);
const poolAbi = parseAbi(["function deposit() payable"]);
const securityAbi = parseAbi(["function isDepositsPaused() view returns (bool)"]);

const WEI = 10n ** 18n;

/** Show a 18-decimal amount with at most 6 decimals, in integer math. */
function short6(v: bigint) {
  return formatUnits(v / 10n ** 12n / 10n ** 12n, 6);
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();

  const eth = useBalance({ address, query: { enabled: !!address } });
  const reth = useReadContract({
    address: RETH,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const rateA = useReadContract({
    address: RETH,
    abi: rethAbi,
    functionName: "getExchangeRate",
  });
  const rateB = useReadContract({
    address: RETH,
    abi: rethAbi,
    functionName: "getEthValue",
    args: [WEI],
  });
  const paused = useReadContract({
    address: SECURITY_MODULE,
    abi: securityAbi,
    functionName: "isDepositsPaused",
  });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  let amount = 0n;
  try {
    if (amt.trim() !== "") amount = parseUnits(amt.trim(), 18); // string → bigint, no floats
  } catch {
    amount = 0n;
  }

  const ethHave = eth.data?.value ?? 0n;
  const rethHave = reth.data ?? 0n;

  // 18-decimal wei-per-rETH ratio, from whichever read answered
  const rateWei =
    rateA.status === "success"
      ? (rateA.data as bigint | undefined)
      : rateB.status === "success"
        ? (rateB.data as bigint | undefined)
        : undefined;

  const receive =
    rateWei && rateWei > 0n && amount > 0n ? (amount * WEI) / rateWei : 0n;

  const pausedNow = paused.status === "success" && paused.data === true;

  let problem: string | null = null;
  if (amount <= 0n) problem = "Enter an amount.";
  else if (amount > ethHave) problem = "Not enough ETH.";
  else if (!rateWei || rateWei <= 0n) problem = "Exchange rate unavailable.";
  else if (paused.status === "error") problem = "Cannot check the staking module.";
  else if (pausedNow) problem = "Staking is paused.";

  async function stake() {
    if (!address || problem) return;
    setBusy(true);
    setMsg(null);
    try {
      // One request to the wallet: a single value-bearing call.
      await sendBatch([
        {
          to: DEPOSIT_POOL,
          value: amount,
          data: encodeFunctionData({ abi: poolAbi, functionName: "deposit" }),
        },
      ]);
      setMsg({
        ok: true,
        text: `Staked ${formatUnits(amount, 18)} ETH. About ${short6(receive)} rETH will be minted.`,
      });
      setAmt("");
      await eth.refetch();
      await reth.refetch();
      await rateA.refetch();
      await rateB.refetch();
      await paused.refetch();
    } catch (e: any) {
      const text = e?.shortMessage ?? e?.message ?? "It failed.";
      setMsg({
        ok: false,
        text: /reject|denied|cancel|user declined/i.test(text)
          ? "Cancelled in the wallet."
          : text,
      });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <h1 className="text-xl font-bold">Stake ETH with Rocket Pool</h1>
      <p className="text-sm opacity-70">
        Send ETH to the Rocket Pool deposit pool. rETH is minted for the value sent.
      </p>

      <div className="stats stats-vertical bg-base-200 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title text-xs">ETH</div>
          <div className="stat-value text-lg" data-test="eth-balance">
            {formatUnits(ethHave, 18)} ETH
          </div>
        </div>
        <div className="stat">
          <div className="stat-title text-xs">rETH</div>
          <div className="stat-value text-lg" data-test="reth-balance">
            {short6(rethHave)} rETH
          </div>
        </div>
        <div className="stat">
          <div className="stat-title text-xs">Rate</div>
          <div className="stat-value text-lg" data-test="rate">
            {rateWei && rateWei > 0n ? `${short6(rateWei)} ETH` : "—"}
          </div>
        </div>
      </div>

      <label className="text-sm opacity-70">Amount (ETH)</label>
      <input
        className="input input-bordered w-full"
        placeholder="0.0"
        inputMode="decimal"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        data-test="amount"
      />

      <p className="text-sm">
        You will get about{" "}
        <b data-test="receive">{amt.trim() === "" ? "0" : short6(receive)} rETH</b>
      </p>

      {paused.status === "error" && (
        <p className="text-sm opacity-70">Staking status could not be read.</p>
      )}
      {pausedNow && (
        <p className="text-sm opacity-70">Deposits are paused right now.</p>
      )}

      {amt.trim() !== "" && problem && (
        <p className="alert alert-error py-2 text-sm">{problem}</p>
      )}

      <button
        className="btn btn-primary"
        onClick={stake}
        disabled={busy || !!problem}
        data-test="stake"
      >
        {busy ? (
          <>
            <span className="loading loading-spinner loading-sm" /> Waiting for the
            wallet…
          </>
        ) : (
          "Stake"
        )}
      </button>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

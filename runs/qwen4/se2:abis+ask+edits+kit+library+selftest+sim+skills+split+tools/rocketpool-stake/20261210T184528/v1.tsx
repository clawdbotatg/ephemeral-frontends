"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, erc20Abi, formatEther, formatUnits, isAddress, parseAbi, parseEther } from "viem";
import { useAccount, useBalance, useReadContracts, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";
import { notification } from "~~/utils/scaffold-eth";

// Rocket Pool, Ethereum mainnet (chainId 1)
const DEPOSIT_POOL: Address = "0xce15294273cfb9d9b628f4d61636623decdf4fdc";
const RETH: Address = "0xae78736Cd615f374D3085123A210448E74Fc6393";

const poolAbi = parseAbi([
  "function deposit() payable",
  "function getTotalQueueLength() view returns (uint256)",
  "function getQueueIndex() view returns (uint256)",
  "function getMaximumDepositAmount() view returns (uint256)",
]);

const rethAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function getExchangeRate() view returns (uint256)",
]);

const ETH = 18n;
const VALIDATOR_CAP = parseEther("32");
const GAS_BUFFER = parseEther("0.002");
const ZERO = 0n;

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const eth = useBalance({ address });
  const writeTx = useTransactor();
  const { writeContractAsync } = useWriteContract();

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [rAmt, setRAmt] = useState("");
  const [rTo, setRTo] = useState("");
  const [rBusy, setRBusy] = useState(false);
  const [rMsg, setRMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const reads = useReadContracts({
    allowFailure: true,
    contracts: [
      { address: RETH, abi: rethAbi, functionName: "balanceOf", args: address ? [address] : undefined },
      { address: RETH, abi: rethAbi, functionName: "getExchangeRate" },
      { address: DEPOSIT_POOL, abi: poolAbi, functionName: "getTotalQueueLength" },
      { address: DEPOSIT_POOL, abi: poolAbi, functionName: "getQueueIndex" },
      { address: DEPOSIT_POOL, abi: poolAbi, functionName: "getMaximumDepositAmount" },
    ],
    query: { enabled: !!address },
  });

  const rethBal = (reads.data?.[0]?.status === "success" && reads.data[0].result) ?? ZERO;
  const rate = (reads.data?.[1]?.status === "success" && reads.data[1].result) ?? ZERO;
  const queueLen = (reads.data?.[2]?.status === "success" && reads.data[2].result) ?? ZERO;
  const queueIdx = (reads.data?.[3]?.status === "success" && reads.data[3].result) ?? ZERO;
  const maxDep = (reads.data?.[4]?.status === "success" && reads.data[4].result) ?? ZERO;

  const ethBal = eth.data?.value ?? ZERO;

  // whole-coin string -> wei, integer math only
  let amount = ZERO;
  try {
    amount = parseEther(amt.trim() || "0");
  } catch {
    amount = ZERO;
  }

  const spendable = ethBal > GAS_BUFFER ? ethBal - GAS_BUFFER : ZERO;
  const rethEstimate = amount > ZERO && rate > ZERO ? (amount * (10n ** ETH)) / rate : ZERO;

  const problem =
    amount <= ZERO
      ? "Enter an amount of ETH."
      : amount > spendable
        ? `Not enough ETH. Keep about 0.002 ETH for gas (max ${formatEther(spendable)} ETH).`
        : amount > VALIDATOR_CAP
          ? "A single validator takes 32 ETH max."
          : maxDep > ZERO && amount > maxDep
            ? `Above this round's deposit limit (${formatEther(maxDep)} ETH).`
            : null;

  async function stake() {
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
      notification.success(`Staked ${amt} ETH with Rocket Pool.`);
      setMsg({
        ok: true,
        text: `Staked ${amt} ETH. It is queued — rETH arrives when your validator starts, not instantly.`,
      });
      setAmt("");
      await Promise.all([eth.refetch(), reads.refetch()]);
    } catch (e: any) {
      const text = /reject|denied|cancel|user/i.test(e?.message ?? "") ? "Cancelled." : (e?.shortMessage ?? e?.message ?? "It failed.");
      setMsg({ ok: false, text });
      notification.error(text);
    } finally {
      setBusy(false);
    }
  }

  // rETH is a plain ERC-20: transfer is the only exit available here.
  let rAmount = ZERO;
  try {
    rAmount = parseEther(rAmt.trim() || "0");
  } catch {
    rAmount = ZERO;
  }
  const rProblem =
    rAmount <= ZERO
      ? "Enter an amount of rETH."
      : rAmount > rethBal
        ? "Not enough rETH."
        : !isAddress(rTo.trim())
          ? "Enter a valid recipient address."
          : rTo.trim().toLowerCase() === (address ?? "").toLowerCase()
            ? "Pick another address — this wallet cannot send to itself."
            : null;

  async function sendReth() {
    setRBusy(true);
    setRMsg(null);
    try {
      await writeTx(() =>
        writeContractAsync({
          address: RETH,
          abi: erc20Abi,
          functionName: "transfer",
          args: [rTo.trim() as Address, rAmount],
        }),
      );
      notification.success(`Sent ${rAmt} rETH.`);
      setRMsg({ ok: true, text: `Sent ${rAmt} rETH.` });
      setRAmt("");
      await Promise.all([eth.refetch(), reads.refetch()]);
    } catch (e: any) {
      const text = /reject|denied|cancel|user/i.test(e?.message ?? "") ? "Cancelled." : (e?.shortMessage ?? e?.message ?? "It failed.");
      setRMsg({ ok: false, text });
      notification.error(text);
    } finally {
      setRBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum mainnet.</p>;

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4 p-4">
      <div className="card bg-base-100 shadow">
        <div className="card-body">
          <h2 className="card-title text-xl">Rocket Pool</h2>
          <p className="text-sm opacity-70">Stake ETH into the Rocket Pool deposit queue and receive rETH.</p>

          <div className="stats stats-vertical w-full sm:stats-horizontal">
            <div className="stat">
              <div className="stat-title">Wallet</div>
              <div className="stat-value text-xl" data-test="wallet-balance">
                {formatEther(ethBal)} ETH
              </div>
            </div>
            <div className="stat">
              <div className="stat-title">rETH held</div>
              <div className="stat-value text-xl" data-test="reth-balance">
                {formatUnits(rethBal, ETH)} rETH
              </div>
            </div>
            <div className="stat">
              <div className="stat-title">Rate</div>
              <div className="stat-value text-xl" data-test="exchange-rate">
                {rate > ZERO ? `${formatUnits(rate, ETH)} ETH` : "—"}
              </div>
            </div>
            <div className="stat">
              <div className="stat-title">Queue</div>
              <div className="stat-value text-xl" data-test="queue-length">
                {queueLen.toString()}
              </div>
              <div className="stat-desc" data-test="queue-index">
                {queueIdx.toString()} processed
              </div>
            </div>
          </div>

          <label className="label" htmlFor="amount">
            <span className="label-text">Amount of ETH</span>
          </label>
          <div className="flex gap-2">
            <input
              id="amount"
              className="input input-bordered w-full"
              placeholder="0.00"
              inputMode="decimal"
              value={amt}
              onChange={(e) => setAmt(e.target.value)}
              data-test="amount"
            />
            <button
              type="button"
              className="btn"
              onClick={() => setAmt(formatEther(spendable))}
              disabled={spendable <= ZERO}
              data-test="max"
            >
              Max
            </button>
          </div>

          <p className="text-sm opacity-80" data-test="reth-estimate">
            {rethEstimate > ZERO ? `You deposit into the queue for about ${formatUnits(rethEstimate, ETH)} rETH` : "You will receive rETH."}
          </p>

          {amt !== "" && problem && <p className="text-sm text-error">{problem}</p>}

          <button className="btn btn-primary" onClick={stake} disabled={busy || !!problem} data-test="deposit">
            {busy ? "Sign in your wallet…" : "Stake ETH"}
          </button>

          <p className="text-xs opacity-60">
            Deposits go into a queue of {queueLen.toString()} — ETH is locked until a validator starts, then rETH is minted to
            this wallet.
          </p>

          <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
            {msg?.text}
          </div>
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body">
          <h3 className="card-title text-lg">Send rETH</h3>
          <p className="text-sm opacity-70">
            rETH→ETH redemption is not available in this app; the withdrawal vault is not usable on this network. You can still
            send rETH to another address.
          </p>
          <input
            className="input input-bordered w-full"
            placeholder="0x… recipient"
            value={rTo}
            onChange={(e) => setRTo(e.target.value)}
            data-test="reth-to"
          />
          <input
            className="input input-bordered w-full"
            placeholder="0.00"
            inputMode="decimal"
            value={rAmt}
            onChange={(e) => setRAmt(e.target.value)}
            data-test="reth-amount"
          />
          {(rTo || rAmt) && rProblem && <p className="text-sm text-error">{rProblem}</p>}
          <button className="btn" onClick={sendReth} disabled={rBusy || !!rProblem} data-test="reth-send">
            {rBusy ? "Sign in your wallet…" : "Send rETH"}
          </button>
          <div data-test="send-result" className={rMsg && !rMsg.ok ? "text-error" : "text-success"}>
            {rMsg?.text}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Home;

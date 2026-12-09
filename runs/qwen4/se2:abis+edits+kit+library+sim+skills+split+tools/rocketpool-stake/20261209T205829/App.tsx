"use client";

import { useMemo, useState } from "react";
import type { NextPage } from "next";
import { type Address, encodeFunctionData, formatUnits, parseAbi, parseUnits } from "viem";
import { useAccount, useBalance, useReadContract, useSendTransaction } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const RETH: Address = "0xae78736Cd615f374D3085123A210448E74Fc6393"; // rETH, 18 decimals
const DEPOSIT_POOL: Address = "0xce15294273cfb9d9b628f4d61636623decdf4fdc"; // RocketDepositPool, payable deposit()

const rethAbi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function getExchangeRate() view returns (uint256)",
  "function getRethValue(uint256 _ethAmount) view returns (uint256)",
]);

const poolAbi = parseAbi(["function deposit() payable returns (uint256)"]);

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const onMainnet = chainId === 1;

  const eth = useBalance({ address, query: { enabled: !!address } });
  const reth = useReadContract({
    address: RETH,
    abi: rethAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && onMainnet },
  });
  const rate = useReadContract({
    address: RETH,
    abi: rethAbi,
    functionName: "getExchangeRate",
    query: { enabled: onMainnet },
  });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // String → wei. No floats anywhere near an amount that goes on chain.
  const { wei, parseError } = useMemo(() => {
    const s = amt.trim();
    if (!s) return { wei: 0n, parseError: null as string | null };
    if (!/^\d*(\.\d*)?$/.test(s) || s === "." || s === "") {
      return { wei: 0n, parseError: "Use a number like 0.5" };
    }
    try {
      return { wei: parseUnits(s, 18), parseError: null as string | null };
    } catch {
      return { wei: 0n, parseError: "At most 18 decimal places" };
    }
  }, [amt]);

  const have = eth.data?.value ?? 0n;
  const haveReth = (reth.data as bigint | undefined) ?? 0n;

  const out = useReadContract({
    address: RETH,
    abi: rethAbi,
    functionName: "getRethValue",
    args: [wei],
    query: { enabled: onMainnet && wei > 0n },
  });
  const outReth = (out.data as bigint | undefined) ?? 0n;

  const problem =
    !address || !onMainnet
      ? null
      : parseError
        ? parseError
        : wei <= 0n
          ? "Enter an amount of ETH."
          : wei > have
            ? "Not enough ETH (leave some for gas)."
            : null;

  const { sendTransactionAsync } = useSendTransaction();
  const writeTx = useTransactor();

  async function stake() {
    if (problem || !address) return;
    setBusy(true);
    setMsg(null);
    try {
      // One call, one signature: ETH goes in as value, rETH comes back to the wallet.
      await writeTx(() =>
        sendTransactionAsync({
          to: DEPOSIT_POOL,
          value: wei,
          data: encodeFunctionData({ abi: poolAbi, functionName: "deposit" }),
        }),
      );
      setMsg({ ok: true, text: `Staked ${amt} ETH.` });
      setAmt("");
      // Refresh every number on the page.
      await Promise.all([eth.refetch(), reth.refetch(), rate.refetch()]);
    } catch (e: any) {
      const text = e?.shortMessage ?? e?.message ?? "It failed.";
      setMsg({ ok: false, text: /reject|denied|cancel/i.test(text) ? "Cancelled." : text });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onMainnet) return <p className="p-4">This app works on Ethereum.</p>;

  const ethText = eth.data ? `${formatUnits(eth.data.value, 18)} ETH` : "—";
  const rethText = `${formatUnits(haveReth, 18)} rETH`;
  const rateText = rate.data ? `${formatUnits(rate.data, 18)} ETH` : "—";
  const outText = out.data ? `${formatUnits(out.data, 18)} rETH` : "—";

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <div className="card bg-base-100 shadow">
        <div className="card-body">
          <h2 className="card-title text-lg">Stake ETH with Rocket Pool</h2>
          <p className="text-sm opacity-70">Send ETH to the deposit pool, get rETH back. No approval needed.</p>

          <div className="stats stats-vertical sm:stats-horizontal bg-base-200 w-full my-2">
            <div className="stat">
              <div className="stat-title text-xs">ETH balance</div>
              <div className="stat-value text-base">
                <b data-test="eth-balance">{ethText}</b>
              </div>
            </div>
            <div className="stat">
              <div className="stat-title text-xs">rETH balance</div>
              <div className="stat-value text-base">
                <b data-test="reth-balance">{rethText}</b>
              </div>
            </div>
            <div className="stat">
              <div className="stat-title text-xs">Rate</div>
              <div className="stat-value text-base">
                <b data-test="rate">{rateText}</b>
                <span className="text-xs opacity-70"> per 1 rETH</span>
              </div>
            </div>
          </div>

          <label className="label" htmlFor="amount">
            <span className="label-text">Amount (ETH)</span>
          </label>
          <input
            id="amount"
            className="input input-bordered w-full"
            placeholder="0.00"
            inputMode="decimal"
            value={amt}
            onChange={e => setAmt(e.target.value)}
            data-test="amount"
          />

          <p className="text-sm">
            You receive <b data-test="receive">{wei > 0n ? outText : "—"}</b>
            {out.isLoading && wei > 0n ? " (calculating…)" : ""}
          </p>

          {problem && amt.trim() !== "" && <p className="text-sm text-error">{problem}</p>}

          <button className="btn btn-primary" onClick={stake} disabled={busy || !!problem} data-test="stake">
            {busy ? <span className="loading loading-spinner loading-sm" /> : null}
            {busy ? "Sign in your wallet…" : "Stake"}
          </button>

          <div data-test="result" className={msg && !msg.ok ? "text-error text-sm" : "text-success text-sm"}>
            {msg?.text}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Home;

"use client";

import { useMemo, useState } from "react";
import type { NextPage } from "next";
import { type Address, erc20Abi, formatEther, formatUnits, parseEther } from "viem";
import { useAccount, useBalance, useReadContract, useSendTransaction } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // Lido wstETH, Ethereum mainnet, 18 decimals

// 4 decimals for the typed amount, so parseEther never sees more precision than we show
const AMOUNT_RE = /^\d{1,12}(\.\d{1,6})?$/;

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const writeTx = useTransactor();
  const { sendTransactionAsync } = useSendTransaction();

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // wallet ETH
  const eth = useBalance({ address, query: { enabled: !!address } });

  // wstETH held
  const wst = useReadContract({
    address: WSTETH,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });

  // ETH per 1 wstETH
  const rate = useReadContract({
    address: WSTETH,
    abi: parseAbiLocal,
    functionName: "stEthPerToken",
    query: { enabled: chainId === 1 },
  });

  // typed amount → wei, as a string only (no floats)
  const valid = AMOUNT_RE.test(amt.trim());
  const wei = useMemo(() => {
    if (!valid) return 0n;
    try {
      return parseEther(amt.trim());
    } catch {
      return 0n;
    }
  }, [amt, valid]);

  // how much wstETH that ETH gives
  const preview = useReadContract({
    address: WSTETH,
    abi: parseAbiLocal,
    functionName: "getWstETHByStETH",
    args: [wei],
    query: { enabled: chainId === 1 && wei > 0n },
  });

  const have = eth.data?.value ?? 0n;
  const wstHave = wst.data ?? 0n;

  const problem =
    chainId !== 1
      ? "This app works on Ethereum."
      : !valid && amt.trim() !== ""
        ? "Enter an amount like 0.5."
        : wei <= 0n
          ? "Enter an amount."
          : wei > have
            ? "Not enough ETH."
            : null;

  const canStake = chainId === 1 && !!address && wei > 0n && wei <= have;

  async function stake() {
    if (!canStake) return;
    setBusy(true);
    setMsg(null);
    try {
      // staking = plain ETH transfer to the wstETH contract, empty calldata; mints wstETH in the same call
      await writeTx(() => sendTransactionAsync({ to: WSTETH, value: wei, data: "0x" }));
      setMsg({ ok: true, text: `Staked ${formatEther(wei)} ETH. You got ${preview.data ? formatEther(preview.data) : "?"} wstETH.` });
      setAmt("");
      await Promise.all([eth.refetch(), wst.refetch(), rate.refetch(), preview.refetch()]);
    } catch (e: any) {
      const m = e?.shortMessage ?? e?.message ?? "";
      setMsg({ ok: false, text: /reject|denied|cancel/i.test(m) ? "Cancelled." : (m || "The stake failed.") });
      await Promise.all([eth.refetch(), wst.refetch(), rate.refetch()]);
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <h1 className="text-xl font-bold">Stake ETH with Lido</h1>

      <div className="stats stats-vertical bg-base-100 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title">ETH</div>
          <div className="stat-value text-xl" data-test="eth-balance">
            {eth.data ? `${formatEther(have)} ETH` : "…"}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">wstETH</div>
          <div className="stat-value text-xl" data-test="wsteth-balance">
            {wst.status === "success" ? `${formatEther(wstHave)} wstETH` : "…"}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Rate</div>
          <div className="stat-value text-xl" data-test="rate">
            {rate.status === "success" ? `${formatUnits(rate.data, 18)} ETH per wstETH` : "…"}
          </div>
        </div>
      </div>

      {chainId !== 1 ? (
        <p className="alert alert-error">This app works on Ethereum mainnet.</p>
      ) : (
        <div className="card bg-base-100 shadow">
          <div className="card-body">
            <label className="label" htmlFor="amount">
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

            <div className="mt-2 text-sm opacity-70">
              You will get{" "}
              <b data-test="receive">
                {preview.status === "success" && preview.data !== undefined
                  ? `${formatEther(preview.data)} wstETH`
                  : wei > 0n
                    ? "…"
                    : "0 wstETH"}
              </b>
            </div>

            {(amt.trim() !== "" || msg) && problem && <p className="text-sm text-error">{problem}</p>}

            <button
              className="btn btn-primary mt-2"
              onClick={stake}
              disabled={busy || !canStake}
              data-test="stake"
            >
              {busy ? <span className="loading loading-spinner loading-sm" /> : null}
              {busy ? "Waiting for your wallet…" : "Stake"}
            </button>

            <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
              {msg?.text ?? ""}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Home;

// --- local ABIs -------------------------------------------------------------
import { parseAbi } from "viem";
const parseAbiLocal = parseAbi([
  "function stEthPerToken() view returns (uint256)",
  "function getWstETHByStETH(uint256 stETHAmount) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
]);

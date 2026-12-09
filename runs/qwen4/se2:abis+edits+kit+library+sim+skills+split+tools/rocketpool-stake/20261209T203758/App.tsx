"use client";

import { useEffect, useState } from "react";
import type { NextPage } from "next";
import { type Address, formatEther, parseEther } from "viem";
import { useAccount, useBalance, useReadContract, useSendTransaction } from "wagmi";
import { notification } from "~~/utils/scaffold-eth";

const RETH: Address = "0xae78736Cd615f374D3085123A210448E74Fc6393"; // rETH, 18 decimals
const POOL: Address = "0xdd3f50f8a6cafbe9b31a427582963f465e745af8"; // Rocket Pool deposit pool (ETH via msg.value)
const GAS_BUFFER = parseEther("0.005"); // keep some ETH back for gas

const erc20Abi = [
  { inputs: [{ name: "account", type: "address" }], name: "balanceOf", outputs: [{ type: "uint256" }], stateMutability: "view" },
  { inputs: [{ name: "_amount", type: "uint256" }], name: "getEthValue", outputs: [{ type: "uint256" }], stateMutability: "view" },
] as const;

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const { sendTransactionAsync } = useSendTransaction();

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const eth = useBalance({ address, query: { enabled: !!address && chainId === 1 } });
  const rate = useReadContract({
    address: RETH,
    abi: erc20Abi,
    functionName: "getEthValue",
    args: [10n ** 18n],
    query: { enabled: chainId === 1 },
  });
  const reth = useReadContract({
    address: RETH,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && chainId === 1 },
  });

  useEffect(() => {
    if (msg?.ok) setMsg({ ok: true, text: "Stake submitted — rETH arrives once the pool processes the deposit." });
  }, [msg]);

  let amountWei = 0n;
  let amountError: string | null = null;
  if (amt.trim() !== "") {
    try {
      amountWei = parseEther(amt.trim());
    } catch {
      amountError = "Enter a valid ETH amount.";
    }
  }

  const ethPerReth = rate.data as bigint | undefined;
  const have = eth.data?.value ?? 0n;

  let problem: string | null = null;
  if (amountWei <= 0n) problem = "Enter an amount.";
  else if (amountError) problem = amountError;
  else if (amountWei + GAS_BUFFER > have) problem = "Not enough ETH for this amount plus gas.";
  else if (ethPerReth === undefined || ethPerReth === 0n)
    problem = "Rate unavailable — try staking anyway or reload.";

  let receiveWei = 0n;
  if (amountWei > 0n && ethPerReth && ethPerReth > 0n) {
    receiveWei = (amountWei * 10n ** 18n) / ethPerReth; // 18 decimals in / 18 decimals out, floored
  }

  async function stake() {
    if (!address || problem) return;
    setBusy(true);
    setMsg(null);
    try {
      const hash = await sendTransactionAsync({ to: POOL, value: amountWei });
      if (!hash) throw new Error("No transaction hash.");
      setMsg({ ok: true, text: `Staked ${amt.trim()} ETH. rETH arrives once the pool processes the deposit.` });
      notification.success("Stake submitted.");
      setAmt("");
      await Promise.all([eth.refetch(), rate.refetch(), reth.refetch()]);
    } catch (e: any) {
      const text = /reject|denied|cancel|user/i.test(e?.message ?? "") ? "Cancelled." : (e?.shortMessage ?? "It failed.");
      setMsg({ ok: false, text });
      notification.error(text);
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <div className="stats stats-vertical shadow bg-base-100">
        <div className="stat">
          <div className="stat-title">ETH balance</div>
          <div className="stat-value text-2xl">
            <b data-test="eth-balance">{eth.data ? `${formatEther(eth.data.value)} ETH` : "…"}</b>
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">rETH balance</div>
          <div className="stat-value text-2xl">
            <b data-test="reth-balance">{reth.status === "success" ? `${formatEther(reth.data as bigint)} rETH` : "0 rETH"}</b>
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Rate (ETH per 1 rETH)</div>
          <div className="stat-value text-2xl">
            <b data-test="rate">{ethPerReth && ethPerReth > 0n ? `${formatEther(ethPerReth).slice(0, 8)} ETH` : "unavailable"}</b>
          </div>
        </div>
      </div>

      <input
        className="input input-bordered w-full"
        placeholder="1.0"
        inputMode="decimal"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        data-test="amount"
      />

      <p>
        You receive{" "}
        <b data-test="receive">{receiveWei > 0n ? `${formatEther(receiveWei)} rETH` : "0 rETH"}</b>
      </p>

      {amt.trim() !== "" && problem && <p className="text-sm text-error">{problem}</p>}

      <button className="btn btn-primary" onClick={stake} disabled={busy || !!problem} data-test="stake">
        {busy ? "Sign in your wallet…" : "Stake ETH"}
      </button>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : msg ? "text-success" : ""}>
        {msg?.text}
      </div>

      <p className="text-xs opacity-70">
        Staking sends ETH straight to the Rocket Pool deposit pool, so there is no approval step. You stake{" "}
        {amt.trim() === "" ? "0" : amt.trim()} ETH and the rETH you get is slightly less, since 1 rETH is worth more than 1 ETH.
      </p>
    </div>
  );
};

export default Home;

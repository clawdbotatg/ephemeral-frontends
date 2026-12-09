"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { erc20Abi, formatEther, parseAbi, parseEther } from "viem";
import { useAccount, useBalance, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const WETH = "0x4200000000000000000000000000000000000006"; // Base
const wethAbi = parseAbi(["function deposit() payable", "function withdraw(uint256 wad)"]);

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const eth = useBalance({ address });
  const weth = useReadContract({ address: WETH, abi: erc20Abi, functionName: "balanceOf", args: address ? [address] : undefined, query: { enabled: !!address } });
  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  let amount = 0n;
  try {
    amount = parseEther(amt);
  } catch {}
  const haveEth = eth.data?.value ?? 0n;
  const haveWeth = weth.data ?? 0n;

  async function run(kind: "wrap" | "unwrap") {
    setBusy(true);
    setMsg("");
    try {
      await writeTx(() =>
        kind === "wrap"
          ? writeContractAsync({ address: WETH, abi: wethAbi, functionName: "deposit", value: amount })
          : writeContractAsync({ address: WETH, abi: wethAbi, functionName: "withdraw", args: [amount] }),
      );
      setMsg(kind === "wrap" ? `Wrapped ${amt} ETH.` : `Unwrapped ${amt} WETH.`);
      setAmt("");
      await Promise.all([eth.refetch(), weth.refetch()]);
    } catch (e: any) {
      setMsg(/reject|denied|cancel/i.test(e?.message ?? "") ? "Cancelled." : (e?.shortMessage ?? "It failed."));
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">This app works on Base.</p>;
  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <div className="stats shadow">
        <div className="stat">
          <div className="stat-title">ETH</div>
          <div className="stat-value text-lg" data-test="eth-balance">{formatEther(haveEth)} ETH</div>
        </div>
        <div className="stat">
          <div className="stat-title">WETH</div>
          <div className="stat-value text-lg" data-test="weth-balance">{formatEther(haveWeth)} WETH</div>
        </div>
      </div>
      <input className="input input-bordered w-full" placeholder="0.0" inputMode="decimal" value={amt} onChange={e => setAmt(e.target.value)} data-test="amount" />
      <div className="flex gap-2">
        <button className="btn btn-primary flex-1" disabled={busy || amount <= 0n || amount > haveEth} onClick={() => run("wrap")} data-test="wrap">Wrap</button>
        <button className="btn btn-secondary flex-1" disabled={busy || amount <= 0n || amount > haveWeth} onClick={() => run("unwrap")} data-test="unwrap">Unwrap</button>
      </div>
      <div data-test="result">{msg}</div>
    </div>
  );
};

export default Home;

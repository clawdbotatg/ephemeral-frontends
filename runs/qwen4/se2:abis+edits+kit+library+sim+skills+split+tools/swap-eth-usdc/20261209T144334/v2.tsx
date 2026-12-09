"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, erc20Abi, formatEther, formatUnits, parseAbi, parseUnits } from "viem";
import { useAccount, useBalance, usePublicClient, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

// Ethereum mainnet
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 decimals
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; // 18 decimals
const ROUTER: Address = "0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D"; // Uniswap V2 Router02

const routerAbi = parseAbi([
  "function getAmountsOut(uint amountIn, address[] path) view returns (uint[] amounts)",
  "function swapExactETHForTokens(uint amountOutMin, address[] path, address to, uint deadline) payable returns (uint[] amounts)",
]);

const AMOUNT_RE = /^\d+(\.\d+)?$/;

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const ethBal = useBalance({ address, query: { enabled: !!address && chainId === 1 } });

  const usdcBal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && chainId === 1 },
  });

  // Whole-coin string → wei, no floats ever touch the value going on chain.
  let amountWei = 0n;
  let amountError: string | null = null;
  if (amt.trim() === "") {
    amountError = null;
  } else if (!AMOUNT_RE.test(amt.trim())) {
    amountError = "Enter a number like 0.5.";
  } else {
    try {
      amountWei = parseUnits(amt.trim(), 18);
    } catch {
      amountError = "Too many decimals.";
    }
  }

  const quoteQuery = useReadContract({
    address: ROUTER,
    abi: routerAbi,
    functionName: "getAmountsOut",
    args: amountWei > 0n ? [amountWei, [WETH, USDC]] : undefined,
    query: { enabled: amountWei > 0n && chainId === 1 },
  });

  const eth = ethBal.data?.value ?? 0n;
  const usdc = usdcBal.data ?? 0n;
  const quoteOut = quoteQuery.data?.[1]; // USDC base units (6)

  let problem: string | null = amountError;
  if (!problem && amt.trim() !== "") {
    if (amountWei <= 0n) problem = "Enter an amount.";
    else if (amountWei > eth) problem = "Not enough ETH.";
    else if (quoteQuery.isError || quoteOut === undefined) problem = "No price available yet.";
  }

  const loadingQuote = amountWei > 0n && quoteQuery.isLoading;

  function refetchAll() {
    ethBal.refetch();
    usdcBal.refetch();
    quoteQuery.refetch();
  }

  async function swap() {
    if (!address || !publicClient || problem || quoteOut === undefined) return;
    setBusy(true);
    setMsg(null);
    try {
      // The minimum is derived from the quote shown on screen: if the fill would be
      // more than 1% below it, the router reverts instead of underpaying the user.
      const amountOutMin = (quoteOut * 9900n) / 10000n;

      // Re-quote right before sending so a stale price fails here, cheaply,
      // instead of reverting on chain.
      const fresh = (await publicClient.readContract({
        address: ROUTER,
        abi: routerAbi,
        functionName: "getAmountsOut",
        args: [amountWei, [WETH, USDC]],
      })) as readonly bigint[];
      if (fresh[1] < amountOutMin) {
        setMsg({ ok: false, text: "Price moved too much. Try again." });
        refetchAll();
        return;
      }

      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
      await writeTx(() =>
        writeContractAsync({
          address: ROUTER,
          abi: routerAbi,
          functionName: "swapExactETHForTokens",
          args: [amountOutMin, [WETH, USDC], address, deadline],
          value: amountWei,
        }),
      );

      setMsg({
        ok: true,
        text: `Swapped ${amt.trim()} ETH for about ${formatUnits(fresh[1], 6)} USDC.`,
      });
      setAmt("");
    } catch (e: any) {
      const raw = e?.shortMessage ?? e?.message ?? "";
      if (/reject|denied|cancel/i.test(raw)) setMsg({ ok: false, text: "Cancelled." });
      else if (/INSUFFICIENT_OUTPUT_AMOUNT|Too little received/i.test(raw))
        setMsg({ ok: false, text: "Price moved too much — swap reverted, nothing was lost." });
      else setMsg({ ok: false, text: raw || "The swap failed." });
    } finally {
      setBusy(false);
      refetchAll();
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <h1 className="text-xl font-bold">Swap ETH → USDC</h1>

      <div className="stats stats-vertical sm:stats-horizontal bg-base-200 w-full">
        <div className="stat">
          <div className="stat-title">ETH balance</div>
          <div className="stat-value text-lg">
            <b data-test="eth-balance">{formatEther(eth)} ETH</b>
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">USDC balance</div>
          <div className="stat-value text-lg">
            <b data-test="usdc-balance">{formatUnits(usdc, 6)} USDC</b>
          </div>
        </div>
      </div>

      <label className="form-control w-full">
        <span className="label-text mb-1">Amount (ETH)</span>
        <input
          className="input input-bordered w-full"
          placeholder="0.5"
          inputMode="decimal"
          value={amt}
          onChange={e => setAmt(e.target.value)}
          disabled={busy}
          data-test="amount"
        />
      </label>

      <p className="text-sm opacity-80">
        You will receive{" "}
        <b data-test="receive">
          {quoteOut !== undefined ? `${formatUnits(quoteOut, 6)} USDC` : "—"}
        </b>
        {loadingQuote && <span className="loading loading-spinner loading-xs ml-2" />}
      </p>

      {problem && <p className="text-sm text-error">{problem}</p>}

      <button
        className="btn btn-primary"
        onClick={swap}
        disabled={busy || !!problem || quoteOut === undefined}
        data-test="swap"
      >
        {busy ? <span className="loading loading-spinner loading-sm" /> : "Swap"}
      </button>

      <div data-test="result" className={msg && !msg.ok ? "text-error text-sm" : "text-success text-sm"}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

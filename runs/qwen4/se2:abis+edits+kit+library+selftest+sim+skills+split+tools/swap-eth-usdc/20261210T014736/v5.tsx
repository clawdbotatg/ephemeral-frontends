"use client";

import { useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  encodeFunctionData,
  erc20Abi,
  formatEther,
  formatUnits,
  parseUnits,
  parseAbi,
  type Address,
} from "viem";
import { useAccount, useBalance, useReadContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

// Ethereum mainnet (chain 1) — all addresses verified on chain.
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; // 18 decimals
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 decimals
const ROUTER: Address = "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45"; // Uniswap V3 SwapRouter02
const QUOTER: Address = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e"; // QuoterV2

// WETH (20) + fee tier 0001f4 (6) + USDC (20)
const PATH =
  "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc20001f4a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";

const wethAbi = parseAbi([
  "function deposit() payable",
  "function approve(address spender, uint256 value) returns (bool)",
]);
const quoterAbi = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
]);
const routerAbi = parseAbi([
  "function exactInput((bytes path, address recipient, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
]);

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const onEthereum = chainId === 1;

  const [amt, setAmt] = useState("");
  const [debounced, setDebounced] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Debounce so a keystroke storm doesn't hit the RPC on every key.
  useEffect(() => {
    const t = setTimeout(() => setDebounced(amt.trim()), 350);
    return () => clearTimeout(t);
  }, [amt]);

  const eth = useBalance({ address, chainId: 1, query: { enabled: onEthereum && !!address } });
  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: 1,
    query: { enabled: onEthereum && !!address },
  });

  // String → bigint, never a float.
  const amount = useMemo(() => {
    if (!debounced) return null;
    if (!/^\d*\.?\d*$/.test(debounced)) return null;
    try {
      return parseUnits(debounced, 18);
    } catch {
      return null;
    }
  }, [debounced]);

  const quoteEnabled = onEthereum && !!address && amount !== null && amount > 0n;

  const quoteHook = useReadContract({
    address: QUOTER,
    abi: quoterAbi,
    functionName: "quoteExactInput",
    args: [PATH, amount ?? 0n],
    chainId: 1,
    query: { enabled: quoteEnabled },
  });

  // Cast to a plain shape: the inferred union from wagmi does not always narrow cleanly here.
  const quote = quoteHook as unknown as {
    data: readonly bigint[] | undefined;
    isError: boolean;
    isSuccess: boolean;
    refetch: () => void;
  };

  const ethHave = eth.data?.value ?? 0n;
  const usdcHave = usdc.data ?? 0n;
  const quoteOut = quote.data?.[0];
  // Never give more than 1% less than the shown quote.
  const minOut = quoteOut !== undefined ? (quoteOut * 99n) / 100n : undefined;

  let problem: string | null = null;
  if (onEthereum) {
    if (!debounced) problem = "Enter an amount of ETH.";
    else if (amount === null) problem = "That amount is not a number.";
    else if (amount === 0n) problem = "Enter an amount of ETH.";
    else if (amount > ethHave) problem = "Not enough ETH for that amount.";
    else if (quote.isError) problem = "No route for this amount. Try again.";
    else if (quoteOut === undefined) problem = "Getting the price…";
  }

  async function swap() {
    if (!address || amount === null || minOut === undefined) return;
    setBusy(true);
    setMsg(null);
    try {
      // One wallet request: wrap → approve the exact amount → swap. All or nothing.
      await sendBatch([
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: amount },
        {
          to: WETH,
          data: encodeFunctionData({
            abi: wethAbi,
            functionName: "approve",
            args: [ROUTER, amount],
          }),
        },
        {
          to: ROUTER,
          data: encodeFunctionData({
            abi: routerAbi,
            functionName: "exactInput",
            args: [{ path: PATH, recipient: address, amountIn: amount, amountOutMinimum: minOut }],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Swapped ${amt.trim()} ETH for USDC.` });
      setAmt("");
      setDebounced("");
    } catch (e: any) {
      const raw = e?.shortMessage ?? e?.message ?? "";
      setMsg({
        ok: false,
        text: /reject|denied|cancel|user/i.test(raw) ? "Cancelled in the wallet." : raw || "The swap failed.",
      });
    } finally {
      setBusy(false);
      await Promise.all([eth.refetch(), usdc.refetch(), quote.refetch()]);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onEthereum) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Swap ETH → USDC</h1>

      <div className="stats stats-vertical w-full bg-base-100 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title">ETH balance</div>
          <div className="stat-value text-lg" data-test="eth-balance">
            {formatEther(ethHave)} ETH
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">USDC balance</div>
          <div className="stat-value text-lg" data-test="usdc-balance">
            {formatUnits(usdcHave, 6)} USDC
          </div>
        </div>
      </div>

      <label className="form-control w-full">
        <span className="label-text mb-1">Amount (ETH)</span>
        <input
          className="input input-bordered w-full"
          placeholder="0.0"
          inputMode="decimal"
          value={amt}
          onChange={(e) => setAmt(e.target.value)}
          data-test="amount"
        />
      </label>

      <div>
        <span className="label-text">You will receive</span>
        <div className="text-lg" data-test="receive">
          {quoteOut !== undefined ? `${formatUnits(quoteOut, 6)} USDC` : "—"}
        </div>
        {quoteOut !== undefined && (
          <div className="text-xs opacity-70">Minimum accepted: {formatUnits(minOut ?? 0n, 6)} USDC (1% slippage)</div>
        )}
      </div>

      {problem && <p className="text-sm opacity-70">{problem}</p>}

      <button
        className="btn btn-primary"
        onClick={swap}
        disabled={busy || !!problem}
        data-test="swap"
      >
        {busy ? "Sign in your wallet…" : "Swap"}
      </button>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : msg ? "text-success" : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

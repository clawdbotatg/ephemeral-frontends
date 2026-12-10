"use client";

import { useCallback, useEffect, useState } from "react";
import { Address as AddressBlockie } from "@scaffold-ui/components";
import type { NextPage } from "next";
import { erc20Abi, formatUnits, isAddress, parseAbi, parseUnits, type Address } from "viem";
import { useAccount, useBalance, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 decimals
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const ROUTER: Address = "0x68b3465833fb72a70ecDF485E0e4C7bD8665Fc45";
const QUOTER: Address = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e";
const FEE = 500; // 0.05% WETH/USDC pool

const quoterAbi = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);

const routerAbi = parseAbi([
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)",
]);

// gas buffer we never touch
const GAS_BUFFER = 2n ** 18n / 4000n; // 0.00025 ETH

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const eth = useBalance({ address });
  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [amt, setAmt] = useState("");
  const [wei, setWei] = useState<bigint | null>(null); // debounced amount in wei
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // string -> bigint, debounced, no floats anywhere
  useEffect(() => {
    let next: bigint | null = null;
    if (/^\d*\.?\d*$/.test(amt) && /\d/.test(amt.replace(".", ""))) {
      try {
        next = parseUnits(amt, 18);
      } catch {
        next = null;
      }
    }
    const t = setTimeout(() => setWei(next), 300);
    return () => clearTimeout(t);
  }, [amt]);

  const quote = useReadContract({
    address: QUOTER,
    abi: quoterAbi,
    functionName: "quoteExactInputSingle",
    args: wei && wei > 0n ? [{ tokenIn: WETH, tokenOut: USDC, amountIn: wei, fee: FEE, sqrtPriceLimitX96: 0n }] : undefined,
    query: { enabled: !!wei && wei > 0n, refetchInterval: 15000 },
  });

  type Quote = readonly [bigint, bigint, number, bigint];
  const amountOut = (quote.data as Quote | undefined)?.[0];
  const haveEth = eth.data?.value ?? 0n;
  const haveUsdc = usdc.data ?? 0n;

  const problem = !wei
    ? "Enter an ETH amount."
    : wei === 0n
      ? "Enter an ETH amount."
      : wei > haveEth
        ? "Not enough ETH."
        : wei + GAS_BUFFER > haveEth
          ? "Leave a little ETH for gas."
          : quote.isError
            ? "No route for this amount."
            : null;

  const disabled = busy || !address || chainId !== 1 || !!problem;

  const swap = useCallback(async () => {
    if (!address || wei === null) return;
    setBusy(true);
    setMsg(null);
    try {
      // fresh quote so the minimum matches what we actually send
      const fresh = await quote.refetch();
      const out = (fresh.data as Quote | undefined)?.[0];
      if (out === undefined) throw new Error("No quote");
      await writeTx(() =>
        writeContractAsync({
          address: ROUTER,
          abi: routerAbi,
          functionName: "exactInputSingle",
          value: wei,
          args: [
            {
              tokenIn: WETH,
              tokenOut: USDC,
              fee: FEE,
              recipient: address,
              amountIn: wei,
              amountOutMinimum: (out * 99n) / 100n, // never more than 1% worse than shown
              sqrtPriceLimitX96: 0n,
            },
          ],
        }),
      );
      setMsg({ ok: true, text: `Swapped ${formatUnits(wei, 18)} ETH → ${formatUnits(out, 6)} USDC.` });
      setAmt("");
      setWei(null);
      await Promise.all([eth.refetch(), usdc.refetch(), quote.refetch()]);
    } catch (e: any) {
      const text = [e?.message, e?.shortMessage, e?.cause?.message].filter(Boolean).join(" ");
      setMsg({
        ok: false,
        text: /reject|denied|cancel|user denied/i.test(text) ? "Cancelled in your wallet." : "Swap failed. Nothing was sent.",
      });
    } finally {
      setBusy(false);
    }
  }, [address, wei, quote, writeContractAsync, writeTx, eth, usdc]);

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <p className="text-sm opacity-70">
        Wallet <AddressBlockie address={address} />
      </p>

      <div className="stats stats-vertical bg-base-100 shadow sm:stats-horizontal w-full">
        <div className="stat">
          <div className="stat-title">ETH</div>
          <div className="stat-value text-xl" data-test="eth-balance">
            {formatUnits(haveEth, 18)} ETH
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">USDC</div>
          <div className="stat-value text-xl" data-test="usdc-balance">
            {formatUnits(haveUsdc, 6)} USDC
          </div>
        </div>
      </div>

      <label className="form-control w-full">
        <span className="label-text">You pay (ETH)</span>
        <input
          className="input input-bordered w-full"
          placeholder="1.5"
          inputMode="decimal"
          value={amt}
          disabled={busy}
          onChange={e => setAmt(e.target.value)}
          data-test="amount"
        />
      </label>

      <div>
        <span className="label-text opacity-70">You receive</span>
        <div className="text-2xl font-semibold" data-test="receive">
          {amountOut !== undefined ? `${formatUnits(amountOut, 6)} USDC` : "0 USDC"}
        </div>
        <div className="text-sm opacity-70">
          {wei && wei > 0n
            ? quote.isLoading || quote.isFetching
              ? "Getting the live price…"
              : "Live quote, Uniswap WETH/USDC 0.05%. The swap fails if you would get more than 1% less."
            : "Type an amount to see the quote."}
        </div>
      </div>

      {problem && (amt || wei !== null) && <p className="alert alert-error py-2 text-sm">{problem}</p>}

      <button className="btn btn-primary" onClick={swap} disabled={disabled} data-test="swap">
        {busy ? <span className="loading loading-spinner loading-sm" /> : null}
        {busy ? "Sign in your wallet…" : "Swap ETH → USDC"}
      </button>

      <div
        data-test="result"
        className={msg ? (msg.ok ? "alert alert-success py-2 text-sm" : "alert alert-error py-2 text-sm") : ""}
      >
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

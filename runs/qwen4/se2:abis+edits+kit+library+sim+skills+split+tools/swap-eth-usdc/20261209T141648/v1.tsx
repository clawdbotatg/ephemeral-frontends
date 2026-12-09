"use client";

import { useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import { erc20Abi, formatUnits, isAddress, parseAbi, parseUnits, type Address } from "viem";
import { useAccount, useBalance, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

/* ------------------------------------------------------------------ */
/* Ethereum mainnet. Every address below was read on chain.            */
/* ------------------------------------------------------------------ */
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 decimals
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; // 18 decimals
const SWAP_ROUTER: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
const QUOTER: Address = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e";
const ETH_USD: Address = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"; // Chainlink ETH/USD

const FEE = 500n; // WETH/USDC 0.05% pool — the deeper of the two tiers
const SLIPPAGE_NUM = 9900n; // keep 99% of the quote → never more than 1% less than shown

const quoterAbi = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);

const routerAbi = parseAbi([
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)",
]);

const feedAbi = parseAbi([
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

/** formatUnits, but always at least 4 decimals so a whole number never reads as an integer. */
function token(v: bigint, decimals: number) {
  const s = formatUnits(v, decimals);
  const [whole, frac = ""] = s.split(".");
  const f = frac.padEnd(4, "0");
  return `${whole}.${f}`;
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const onMainnet = chainId === 1;

  const eth = useBalance({ address, query: { enabled: !!address } });
  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });

  const [typed, setTyped] = useState("");
  const [amount, setAmount] = useState(""); // debounced copy of typed
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setAmount(typed.trim()), 400);
    return () => clearTimeout(t);
  }, [typed]);

  let amountIn = 0n;
  let parseFailed = false;
  if (amount) {
    try {
      amountIn = parseUnits(amount, 18); // string → wei, no floats anywhere
    } catch {
      parseFailed = true;
    }
  }

  const haveEth = eth.data?.value ?? 0n;
  const haveUsdc = usdc.data ?? 0n;

  const problem = !onMainnet
    ? "This app works on Ethereum."
    : !amount
      ? null
      : parseFailed
        ? "Enter a number like 0.01."
        : amountIn <= 0n
          ? "Enter an amount."
          : amountIn > haveEth
            ? "Not enough ETH."
            : null;

  const quote = useReadContract({
    address: QUOTER,
    abi: quoterAbi,
    functionName: "quoteExactInputSingle",
    args: [
      {
        tokenIn: WETH,
        tokenOut: USDC,
        amountIn,
        fee: FEE,
        sqrtPriceLimitX96: 0n,
      },
    ],
    query: { enabled: onMainnet && !!address && amountIn > 0n },
  });

  const quotedOut = quote.data?.[0];

  // USD context, display only. Labelled when unavailable.
  const feedDecimals = useReadContract({
    address: ETH_USD,
    abi: feedAbi,
    functionName: "decimals",
    query: { enabled: onMainnet },
  });
  const feedRound = useReadContract({
    address: ETH_USD,
    abi: feedAbi,
    functionName: "latestRoundData",
    query: { enabled: onMainnet },
  });
  const usdPerEth = useMemo(() => {
    const d = feedDecimals.data;
    const answer = feedRound.data?.[1];
    if (d === undefined || answer === undefined || answer <= 0n) return null;
    return Number(answer) / 10 ** Number(d);
  }, [feedDecimals.data, feedRound.data]);

  const usdOfAmount = usdPerEth !== null && amountIn > 0n ? usdPerEth * Number(formatUnits(amountIn, 18)) : null;
  const usdOfQuote = usdPerEth !== null && quotedOut !== undefined ? usdPerEth * Number(formatUnits(quotedOut, 6)) : null;

  const minOut = quotedOut !== undefined ? (quotedOut * SLIPPAGE_NUM) / 10000n : undefined;
  const blocked = !!problem || quote.isLoading || quote.isFetching || quotedOut === undefined || !!quote.error || busy;

  async function swap() {
    if (!address || blocked || minOut === undefined) return;
    setBusy(true);
    setMsg(null);
    try {
      await writeTx(() =>
        writeContractAsync({
          address: SWAP_ROUTER,
          abi: routerAbi,
          functionName: "exactInputSingle",
          args: [
            {
              tokenIn: WETH,
              tokenOut: USDC,
              fee: FEE,
              recipient: address,
              amountIn,
              amountOutMinimum: minOut,
              sqrtPriceLimitX96: 0n,
            },
          ],
          value: amountIn,
        }),
      );
      setMsg({ ok: true, text: `Swapped ${amount} ETH for ${token(quotedOut, 6)} USDC.` });
      setTyped("");
      await Promise.all([eth.refetch(), usdc.refetch(), quote.refetch()]);
    } catch (e: any) {
      const text = e?.message ?? "";
      setMsg({
        ok: false,
        text: /reject|denied|cancel|user rejected/i.test(text) ? "Cancelled in your wallet." : (e?.shortMessage ?? "The swap failed."),
      });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onMainnet) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Swap ETH for USDC</h1>

      <div className="stats stats-vertical w-full shadow">
        <div className="stat">
          <div className="stat-title">ETH balance</div>
          <div className="stat-value text-2xl">
            <b data-test="eth-balance">{eth.isLoading ? "…" : token(haveEth, 18)} ETH</b>
          </div>
          {usdPerEth !== null && (
            <div className="stat-desc">≈ ${(usdPerEth * Number(formatUnits(haveEth, 18))).toFixed(2)}</div>
          )}
        </div>
        <div className="stat">
          <div className="stat-title">USDC balance</div>
          <div className="stat-value text-2xl">
            <b data-test="usdc-balance">{usdc.isLoading ? "…" : token(haveUsdc, 6)} USDC</b>
          </div>
        </div>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-sm opacity-70">Amount (ETH)</span>
        <input
          className="input input-bordered w-full"
          placeholder="0.01"
          inputMode="decimal"
          value={typed}
          onChange={e => {
            const v = e.target.value;
            if (/^\d*\.?\d*$/.test(v)) setTyped(v);
          }}
          data-test="amount"
        />
      </label>

      <div>
        You will receive{" "}
        <b data-test="receive">
          {amount && !problem && quotedOut !== undefined ? `${token(quotedOut, 6)} USDC` : "— USDC"}
        </b>
        {usdOfQuote !== null && quotedOut !== undefined && <span className="ml-1 text-sm opacity-70">≈ ${usdOfQuote.toFixed(2)}</span>}
        {usdPerEth === null && amount !== "" && <span className="ml-1 text-sm opacity-70">(price unavailable)</span>}
        {amount !== "" && usdOfAmount !== null && !problem && (
          <span className="ml-1 text-sm opacity-70">for {token(amountIn, 18)} ETH ≈ ${usdOfAmount.toFixed(2)}</span>
        )}
      </div>

      <div className="text-sm opacity-70">
        Rate ≈ 1 ETH ={" "}
        {quotedOut !== undefined && amountIn > 0n ? token((quotedOut * 10n ** 18n) / amountIn, 6) : "—"} USDC. Minimum received is
        {minOut !== undefined ? ` ${token(minOut, 6)} USDC` : " —"} (1% slippage).
      </div>

      {quote.error && amount !== "" && !problem && (
        <p className="alert alert-error py-2 text-sm">No route for this amount. Try a different size.</p>
      )}
      {problem && amount !== "" && <p className="text-sm text-error">{problem}</p>}

      <button className="btn btn-primary" onClick={swap} disabled={blocked} data-test="swap">
        {busy ? (
          <>
            <span className="loading loading-spinner loading-sm" /> Waiting for your wallet…
          </>
        ) : (
          "Swap"
        )}
      </button>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : msg ? "text-success" : ""}>
        {msg?.text}
      </div>

      <p className="text-xs opacity-60">
        Route: Uniswap v3 WETH/USDC 0.05% · {isAddress(WETH) ? "WETH in as native ETH" : ""}
      </p>
    </div>
  );
};

export default Home;

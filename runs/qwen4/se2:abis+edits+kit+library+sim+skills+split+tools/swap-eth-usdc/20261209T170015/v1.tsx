"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, erc20Abi, formatUnits, parseAbi } from "viem";
import { useAccount, useBalance, useReadContract, useWriteContract } from "wagmi";
import { notification } from "~~/utils/scaffold-eth";

// Ethereum mainnet
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 decimals
const ROUTER: Address = "0xE592427A0AEce92De3Edee1F18E0157C05861564"; // Uniswap V3 SwapRouter
const QUOTER: Address = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e"; // Uniswap V3 QuoterV2
const ETH_USD: Address = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"; // Chainlink ETH/USD
const FEE = 3000; // 0.05% ETH/USDC pool

const routerAbi = parseAbi([
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)",
]);

const quoterAbi = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);

const chainAbi = parseAbi(["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)"]);

const WEI = 10n ** 18n;

/** Decimal string ("1.5", ".5", "2") -> wei, bigint only. null when it is not a usable number. */
function parseEth(s: string): bigint | null {
  const t = s.trim();
  if (!/^\d*\.?\d*$/.test(t)) return null;
  if (!/\d/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  if (frac.length > 18) return null;
  return BigInt(whole === "" ? "0" : whole) * WEI + BigInt((frac + "0".repeat(18)).slice(0, 18));
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();

  const eth = useBalance({ address, query: { enabled: !!address } });
  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const price = useReadContract({
    address: ETH_USD,
    abi: chainAbi,
    functionName: "latestRoundData",
  });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const amountWei = parseEth(amt) ?? 0n;

  const quote = useReadContract({
    address: QUOTER,
    abi: quoterAbi,
    functionName: "quoteExactInputSingle",
    args: [{ tokenIn: WETH, tokenOut: USDC, amountIn: amountWei, fee: FEE, sqrtPriceLimitX96: 0n }],
    query: { enabled: !!address && amountWei > 0n },
  });

  const { writeContractAsync } = useWriteContract();

  const ethHave = eth.data?.value ?? 0n;
  const usdcHave = usdc.data ?? 0n;
  const amountOut = quote.data?.[0] ?? null;

  const ethUsd = price.data ? Number(price.data[1]) / 1e8 : null; // 8 decimals, dollars

  let problem: string | null = null;
  if (amt.trim() !== "" && parseEth(amt) === null) problem = "Enter a number, up to 18 decimals.";
  else if (amountWei <= 0n && amt.trim() !== "") problem = "Enter an amount.";
  else if (amountWei > ethHave) problem = "Not enough ETH for that amount.";
  else if (amountWei > 0n && quote.data === undefined) problem = "No route found — quote unavailable.";

  async function swap() {
    setBusy(true);
    setMsg(null);
    try {
      // Fresh quote right before signing, so the minimum matches the chain now.
      const fresh = await quote.refetch();
      const out = fresh.data?.[0];
      if (out === undefined) throw new Error("No quote available.");
      if (amountWei > ethHave) throw new Error("Not enough ETH for that amount.");

      const minOut = out - out / 100n; // never accept less than 1% below the shown quote
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);

      const hash = await writeContractAsync({
        address: ROUTER,
        abi: routerAbi,
        functionName: "exactInputSingle",
        args: [
          {
            tokenIn: WETH,
            tokenOut: USDC,
            fee: FEE,
            recipient: address as Address,
            deadline,
            amountIn: amountWei,
            amountOutMinimum: minOut,
            sqrtPriceLimitX96: 0n,
          },
        ],
        value: amountWei, // the router takes native ETH from msg.value
      });

      setMsg({ ok: true, text: `Swapped ${amt} ETH for ${formatUnits(out, 6)} USDC. ${hash.slice(0, 10)}…` });
      notification.success("Swap landed.");
      setAmt("");
      await Promise.all([eth.refetch(), usdc.refetch(), quote.refetch()]);
    } catch (e: any) {
      const text = /reject|denied|cancel|user denied/i.test(e?.message ?? "")
        ? "Cancelled."
        : (e?.shortMessage ?? e?.message ?? "The swap failed.");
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
      <div className="card bg-base-100 shadow">
        <div className="card-body">
          <h2 className="card-title text-lg">Swap ETH for USDC</h2>
          <p className="text-sm opacity-70">Uniswap V3 · ETH/USDC 0.05%</p>

          <div className="stats stats-vertical w-full">
            <div className="stat py-2">
              <div className="stat-title">ETH balance</div>
              <div className="stat-value text-lg" data-test="eth-balance">
                {formatUnits(ethHave, 18)} ETH
              </div>
              <div className="stat-desc">
                {ethUsd === null ? "price unavailable" : `≈ $${(Number(formatUnits(ethHave, 18)) * ethUsd).toFixed(2)}`}
              </div>
            </div>
            <div className="stat py-2">
              <div className="stat-title">USDC balance</div>
              <div className="stat-value text-lg" data-test="usdc-balance">
                {formatUnits(usdcHave, 6)} USDC
              </div>
            </div>
          </div>

          <label className="label" htmlFor="amount">
            <span className="label-text">You pay</span>
          </label>
          <input
            id="amount"
            className="input input-bordered w-full"
            placeholder="1.5"
            inputMode="decimal"
            value={amt}
            onChange={e => setAmt(e.target.value)}
            data-test="amount"
          />

          <label className="label" htmlFor="amount">
            <span className="label-text">You receive</span>
          </label>
          <div className="input input-bordered w-full flex items-center" data-test="receive">
            {amountOut === null || amountOut === undefined
              ? "—"
              : `${formatUnits(amountOut, 6)} USDC`}
            {amountOut !== null && amountOut !== undefined && ethUsd !== null && (
              <span className="ml-auto text-sm opacity-70">
                ≈ ${(Number(formatUnits(amountOut, 6)) * 1).toFixed(2)}
              </span>
            )}
          </div>
          {amountOut !== null && amountOut !== undefined && (
            <p className="text-xs opacity-70">
              Rate ≈ {Number(formatUnits(ethHave === 0n ? 0n : 0n, 18)) === 0 ? "" : ""}
              {(Number(formatUnits(amountOut, 6)) / Number(formatUnits(amountWei, 18))).toFixed(4)} USDC per ETH ·
              minimum accepted {formatUnits(amountOut - amountOut / 100n, 6)} USDC (1% slippage)
            </p>
          )}

          {problem && <p className="text-sm text-error">{problem}</p>}

          <button
            className="btn btn-primary"
            onClick={swap}
            disabled={busy || !!problem || amountWei <= 0n || amountOut === null || amountOut === undefined}
            data-test="swap"
          >
            {busy ? (
              <>
                <span className="loading loading-spinner loading-sm" /> Sign in your wallet…
              </>
            ) : (
              "Swap"
            )}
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

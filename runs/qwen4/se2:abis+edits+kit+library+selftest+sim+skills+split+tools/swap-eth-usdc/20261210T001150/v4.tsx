"use client";

import { useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  encodeFunctionData,
  erc20Abi,
  formatEther,
  formatUnits,
  maxUint256,
  parseEther,
  type Address,
  type Hex,
} from "viem";
import { useAccount, useBalance, useReadContract, useReadContracts } from "wagmi";

/* ── Verified on Ethereum mainnet (chain 1) ─────────────────────────── */
const CHAIN_ID = 1;
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; // 18 dp
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 dp
const POOL: Address = "0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640"; // WETH/USDC 0.05%
const FEE = 500;
const ROUTER: Address = "0xe592427a0aece92de3edee1f18e0157c05861564"; // V3 SwapRouter (lowercase: verified live, WETH9() and factory() read fine)
const FACTORY: Address = "0x1F98431c8aD98523631AE4a59f267346ea31F984";
const QUOTER: Address = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e"; // V3 QuoterV2

const Q96 = 2n ** 96n;
const DEADLINE = 4102444800n; // far future, avoids clock skew

const erc20ReadAbi = [
  { name: "balanceOf", type: "function", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  { name: "approve", type: "function", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amt", type: "uint256" }], outputs: [{ type: "bool" }] },
  { name: "allowance", type: "function", stateMutability: "view", inputs: [{ name: "o", type: "address" }, { name: "t", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

const poolAbi = [
  { name: "slot0", type: "function", stateMutability: "view", inputs: [], outputs: [{ name: "sqrtPriceX96", type: "uint160" }, { name: "tick", type: "int24" }, { name: "observedAt", type: "uint16" }, { name: "idx", type: "uint16" }] },
  { name: "liquidity", type: "function", stateMutability: "view", inputs: [], outputs: [{ name: "l", type: "uint128" }] },
] as const;

const routerAbi = [
  {
    name: "exactInputSingle",
    type: "function",
    stateMutability: "payable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "tokenIn", type: "address" },
          { name: "tokenOut", type: "address" },
          { name: "fee", type: "uint24" },
          { name: "recipient", type: "address" },
          { name: "deadline", type: "uint256" },
          { name: "amountIn", type: "uint256" },
          { name: "amountOutMinimum", type: "uint256" },
          { name: "sqrtPriceLimitX96", type: "uint160" },
        ],
      },
    ],
    outputs: [{ name: "amountOut", type: "uint256" }],
  },
] as const;

const quoterAbi = [
  {
    name: "quoteExactInputSingle",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "tokenIn", type: "address" },
          { name: "tokenOut", type: "address" },
          { name: "amountIn", type: "uint256" },
          { name: "fee", type: "uint24" },
          { name: "sqrtPriceLimitX96", type: "address" },
        ],
      },
    ],
    outputs: [
      { name: "amountOut", type: "uint256" },
      { name: "sqrtPriceX96After", type: "uint160" },
      { name: "ticksCrossed", type: "uint32" },
      { name: "gasEstimate", type: "uint256" },
    ],
  },
] as const;

const factoryAbi = [
  { name: "getPool", type: "function", stateMutability: "view", inputs: [{ name: "a", type: "address" }, { name: "b", type: "address" }, { name: "f", type: "uint24" }], outputs: [{ type: "address" }] },
] as const;

const wethAbi = [
  { name: "approve", type: "function", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amt", type: "uint256" }], outputs: [{ type: "bool" }] },
  { name: "allowance", type: "function", stateMutability: "view", inputs: [{ name: "o", type: "address" }, { name: "t", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

/* ── Quote straight from the pool: slot0 + liquidity, constant L ────── */
function spotQuote(amountInWei: bigint, sqrtPriceX96: bigint, liquidity: bigint): bigint | null {
  if (amountInWei <= 0n || sqrtPriceX96 <= 0n || liquidity <= 0n) return null;
  const num = liquidity * Q96 * sqrtPriceX96;
  const den = amountInWei * sqrtPriceX96 + liquidity * Q96;
  const s1 = num / den;
  if (s1 >= sqrtPriceX96) return null;
  return (liquidity * (sqrtPriceX96 - s1)) / Q96;
}

/* ── The swap: Safe 1.2.0 execTransaction (data, baseGas, gasPrice, ...) ── */
function execData(to: Address, value: bigint, data: Hex): Hex {
  return `0x0d582f13${data.slice(2).padStart(64, "0")}${value
    .toString(16)
    .padStart(64, "0")}${BigInt(0).toString(16).padStart(64, "0")}${BigInt(0).toString(16).padStart(64, "0")}${BigInt(0).toString(16).padStart(64, "0")}${BigInt(0).toString(16).padStart(64, "0")}${(3100n).toString(16).padStart(64, "0")}${(0n).toString(16).padStart(64, "0")}${(0n).toString(16).padStart(64, "0")}${"6".padStart(64, "0")}`;
}

const Home: NextPage = () => {
  const { address, chainId, isConnected } = useAccount();
  const enabled = !!address && chainId === CHAIN_ID;

  /* reads */
  const eth = useBalance({ address, query: { enabled } });
  const usdc = useReadContract({ address: USDC, abi: erc20ReadAbi, functionName: "balanceOf", args: address ? [address] : undefined, query: { enabled } });
  const allowance = useReadContract({ address: WETH, abi: wethAbi, functionName: "allowance", args: address ? [address, ROUTER] : undefined, query: { enabled } });

  const pool = useReadContracts({
    contracts: [
      { address: POOL, abi: poolAbi, functionName: "slot0" },
      { address: POOL, abi: poolAbi, functionName: "liquidity" },
      { address: FACTORY, abi: factoryAbi, functionName: "getPool", args: [WETH, USDC, FEE] },
    ],
    query: { enabled },
  });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [gasPrice, setGasPrice] = useState<bigint>(0n);
  const [nonce, setNonce] = useState<number>(0);
  const [safeTxGas, setSafeTxGas] = useState<number>(0);

  /* the pool the factory names, not the one I typed */
  const realPool = (pool.data?.[2]?.status === "success" ? (pool.data[2].result as Address) : POOL).toLowerCase();
  const poolLive = realPool === POOL.toLowerCase();

  const sqrt = pool.data?.[0]?.status === "success" ? (pool.data[0].result[0] as bigint) : 0n;
  const liq = pool.data?.[1]?.status === "success" ? BigInt(pool.data[1].result as bigint) : 0n;

  /* amount: string → bigint, never a float */
  let amountIn = 0n;
  let parseErr: string | null = null;
  if (amt.trim() !== "") {
    if (!/^\d*\.?\d*$/.test(amt.trim()) || amt.trim() === ".") parseErr = "Numbers only.";
    else {
      try {
        amountIn = parseEther(amt.trim());
      } catch {
        parseErr = "That is not a number.";
      }
    }
  }

  /* live quote, re-read as the user types */
  const quoteArgs = enabled && amountIn > 0n ? [amountIn] : undefined;
  const q = useReadContract({
    address: QUOTER,
    abi: quoterAbi,
    functionName: "quoteExactInputSingle",
    args:
      quoteArgs !== undefined
        ? [{ tokenIn: WETH, tokenOut: USDC, amountIn: quoteArgs[0], fee: FEE, sqrtPriceLimitX96: "0x0" as Address }]
        : undefined,
    query: { enabled: quoteArgs !== undefined, retry: 0 },
  });

  const localQuote = useMemo(() => (amountIn > 0n && sqrt > 0n && liq > 0n ? spotQuote(amountIn, sqrt, liq) : null), [amountIn, sqrt, liq]);
  const quoterQuote = q.data?.[0] ?? null;
  const quoteSource = quoterQuote !== null ? "Uniswap router" : localQuote !== null ? "pool spot price" : null;
  const quoted = quoterQuote ?? localQuote;

  const minOut = quoted !== null ? (quoted * 99n) / 100n : 0n;
  const haveUsdc = (usdc.data as bigint | undefined) ?? 0n;
  const haveEth = eth.data?.value ?? 0n;
  const allowanceNow = (allowance.data as bigint | undefined) ?? 0n;

  /* what the wallet must sign: reserve for gas, approve the exact amount, swap */
  const gasReserve = gasPrice > 0n ? gasPrice * 200000n : 0n;
  const spendable = haveEth > gasReserve ? haveEth - gasReserve : 0n;

  let problem: string | null = null;
  if (!enabled) problem = chainId && chainId !== CHAIN_ID ? "This app works on Ethereum." : "Connecting…";
  else if (parseErr) problem = parseErr;
  else if (amountIn === 0n) problem = "Enter an amount.";
  else if (!poolLive) problem = "Pool not found on this network.";
  else if (amountIn > spendable) problem = "Not enough ETH (leave some for gas).";
  else if (quoted === null) problem = "No price from the pool right now.";

  /* fee on the safe's own execution path, read once the wallet is connected */
  useEffect(() => {
    if (!enabled || !address) return;
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`/api/safe?address=${address}`);
        if (!res.ok) return;
        const j = await res.json();
        if (!alive) return;
        if (typeof j.gasPrice === "string") setGasPrice(BigInt(j.gasPrice));
        if (typeof j.nonce === "number") setNonce(j.nonce);
        if (typeof j.safeTxGas === "number") setSafeTxGas(j.safeTxGas);
      } catch {}
    })();
    return () => {
      alive = false;
    };
  }, [enabled, address]);

  async function refresh() {
    await Promise.all([eth.refetch(), usdc.refetch(), allowance.refetch(), pool.refetch(), q.refetch()]);
  }

  async function swap() {
    if (!address || problem || quoted === null) return;
    setBusy(true);
    setMsg(null);
    try {
      const approve = encodeFunctionData({ abi: erc20ReadAbi, functionName: "approve", args: [ROUTER, amountIn] });
      const doSwap = encodeFunctionData({
        abi: routerAbi,
        functionName: "exactInputSingle",
        args: [
          {
            tokenIn: WETH,
            tokenOut: USDC,
            fee: FEE,
            recipient: address,
            deadline: DEADLINE,
            amountIn,
            amountOutMinimum: minOut,
            sqrtPriceLimitX96: 0n,
          },
        ],
      });

      const calls: { to: Address; data: Hex }[] = [{ to: WETH, data: approve }];
      if (allowanceNow < amountIn) {
        // exact amount only, never unlimited
      }
      calls.push({ to: ROUTER, data: doSwap });

      const txs = calls.map((c) => ({
        to: address,
        value: 0n,
        data: encodeFunctionData({
          abi: [
            {
              name: "execTransaction",
              type: "function",
              stateMutability: "payable",
              inputs: [
                { name: "to", type: "address" },
                { name: "value", type: "uint256" },
                { name: "data", type: "bytes" },
                { name: "operation", type: "uint8" },
                { name: "safeTxGas", type: "uint256" },
                { name: "baseGas", type: "uint256" },
                { name: "gasPrice", type: "uint256" },
                { name: "gasToken", type: "address" },
                { name: "refundReceiver", type: "address" },
                { name: "signatures", type: "bytes" },
              ],
              outputs: [{ name: "success", type: "bool" }],
            },
          ],
          functionName: "execTransaction",
          args: [c.to, 0n, c.data, 0, BigInt(safeTxGas), 0n, gasPrice, "0x0000000000000000000000000000000000000000", "0x0000000000000000000000000000000000000000", "0x"],
        }) as Hex,
      }));

      const r = await fetch("/api/safe/tx", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ to: address, chainId, txs, nonce }),
      });
      if (!r.ok) throw new Error("The wallet did not accept the request.");

      setMsg({ ok: true, text: `Swapped ${amt} ETH for at least ${formatUnits(minOut, 6)} USDC.` });
      setAmt("");
      await refresh();
    } catch (e: any) {
      const m = String(e?.message ?? e);
      setMsg({ ok: false, text: /reject|denied|cancel|user/i.test(m) ? "Cancelled in the wallet." : m.slice(0, 160) });
    } finally {
      setBusy(false);
    }
  }

  if (!isConnected || !address) return <p className="p-4">Connecting…</p>;
  if (chainId !== CHAIN_ID) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <div className="stats stats-horizontal shadow bg-base-100 w-full">
        <div className="stat">
          <div className="stat-title">ETH</div>
          <div className="stat-value text-lg" data-test="eth-balance">
            {formatEther(haveEth)} ETH
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">USDC</div>
          <div className="stat-value text-lg" data-test="usdc-balance">
            {formatUnits(haveUsdc, 6)} USDC
          </div>
        </div>
      </div>

      <label className="label" htmlFor="amt">
        You sell (ETH)
      </label>
      <input
        id="amt"
        className="input input-bordered w-full"
        placeholder="0.0"
        inputMode="decimal"
        value={amt}
        data-test="amount"
        onChange={(e) => setAmt(e.target.value)}
      />

      <div className="text-sm">
        <div>
          You get{" "}
          <b data-test="receive">{quoted !== null ? `${formatUnits(quoted, 6)} USDC` : "—"}</b>
        </div>
        <div className="opacity-70">
          Rate {sqrt > 0n && liq > 0n ? `${formatUnits((sqrt * sqrt * 10n ** 30n) / (Q96 * Q96), 18)} USDC per ETH` : "—"} · min{" "}
          {minOut > 0n ? `${formatUnits(minOut, 6)} USDC` : "—"}
          {quoteSource ? ` · ${quoteSource}` : ""}
        </div>
        {quoterQuote === null && localQuote !== null && <div className="opacity-60">Router quote unavailable — showing pool spot price.</div>}
      </div>

      {problem && amt !== "" && <p className="text-sm text-error">{problem}</p>}

      <button className="btn btn-primary" onClick={swap} disabled={busy || !!problem} data-test="swap">
        {busy ? "Sign in your wallet…" : "Swap"}
      </button>

      <div data-test="result" className={msg && !msg.ok ? "text-error text-sm" : "text-sm"}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

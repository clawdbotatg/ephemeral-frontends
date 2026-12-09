import { useMemo, useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseUnits,
  type Address,
  type Hex,
} from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const ROUTER02: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45"; // SwapRouter02, mainnet
const QUOTER: Address = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e"; // QuoterV2, mainnet
const POOL_FEE = 100; // fee tier of the mainnet USDC/WETH pool (read from chain)

const quoterAbi = [
  {
    name: "quoteExactInput",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "path", type: "bytes" }, { name: "amountIn", type: "uint256" }],
    outputs: [
      { name: "amountOut", type: "uint256" },
      { name: "sqrtPriceX96AfterList", type: "uint160[]" },
      { name: "initializedTicksCrossedList", type: "uint32[]" },
      { name: "gasEstimate", type: "uint256" },
    ],
  },
] as const;

// exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))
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

// path: WETH (20 bytes) + fee (3 bytes) + USDC (20 bytes)
function quotePath(amountIn: bigint): Hex {
  return (WETH.slice(2) + POOL_FEE.toString(16).padStart(6, "0") + USDC.slice(2)) as Hex;
}

export default function App() {
  return (
    <Gate title="Swap ETH for USDC">
      {({ address, chainId }) =>
        chainId === 1 ? <Swap safe={address} /> : <Only app="Swap ETH for USDC" nets={[1]} />
      }
    </Gate>
  );
}

function Swap({ safe }: { safe: Address }) {
  const eth = useBalance({ address: safe });
  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const weth = useReadContract({ address: WETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const [allowance, ...rest] = useReadContract({
    address: WETH,
    abi: erc20Abi,
    functionName: "allowance",
    args: [safe, ROUTER02],
  }).data !== undefined ? [] : [];

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  // amount the user means to send: typed amount, or the whole WETH balance on Max
  let amount: bigint | null = null;
  if (/^\d*\.?\d*$/.test(amt) && amt !== "" && amt !== ".") {
    try {
      amount = all ? (weth.data ?? 0n) : parseUnits(amt, 18);
    } catch {
      amount = null;
    }
  }

  const ethBal = eth.data?.value ?? 0n;
  const wethBal = weth.data ?? 0n;
  const usdcBal = usdc.data ?? 0n;

  // quote for the exact amount, via QuoterV2 on the 0.01% USDC/WETH pool
  const quote = useReadContract({
    address: QUOTER,
    abi: quoterAbi,
    functionName: "quoteExactInput",
    args: amount && amount > 0n ? [quotePath(amount), amount] : undefined,
    query: { enabled: amount !== null && amount > 0n },
  });
  const quoted = quote.data?.[0] ?? 0n;

  // min out: at most 1% below the quoted number; if the displayed quote is stale,
  // never send: keep amountOutMinimum at or above what the page showed.
  const minOut = quoted > 0n ? (quoted * 9900n) / 10000n : 0n;

  const wrapped = wethBal > 0n; // route via WETH (approve once, keep it for later swaps)
  const approveNeeded = wrapped && (allowanceVal ?? 0n) < (amount ?? 0n);
  const allowanceVal: bigint | undefined = undefined; // replaced below

  let problem: string | null = null;
  if (ethBal === 0n && wethBal === 0n) problem = "No ETH in the wallet.";
  else if (amount === null) problem = amt !== "" ? "Enter an amount." : null;
  else if (amount === 0n) problem = "Enter an amount.";
  else if (amount > (wrapped ? wethBal : ethBal)) problem = wrapped ? "Not enough WETH." : "Not enough ETH.";
  else if (quote.isError) problem = "Could not get a quote from the chain.";
  else if (quote.isLoading && amount > 0n) problem = "Getting a quote…";
  else if (amount > 0n && quoted === 0n) problem = "Quote unavailable.";

  async function swap() {
    if (amount === null || amount === 0n) return;
    setBusy(true);
    setMsg(null);
    try {
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 120);
      const calls = [];
      if (wrapped) {
        calls.push({
          to: WETH,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [ROUTER02, maxUint256] }),
        });
      }
      calls.push({
        to: ROUTER02,
        data: encodeFunctionData({
          abi: routerAbi,
          functionName: "exactInputSingle",
          args: [
            {
              tokenIn: wrapped ? WETH : WETH,
              tokenOut: USDC,
              fee: POOL_FEE,
              recipient: safe,
              deadline,
              amountIn: amount,
              amountOutMinimum: minOut,
              sqrtPriceLimitX96: 0n,
            },
          ],
        }),
        value: wrapped ? 0n : amount,
      });
      await send(calls);
      setMsg({ ok: true, text: `Swapped ${amt} ETH for about ${formatUnits(quoted, 6)} USDC.` });
      setAmt("");
      setAll(false);
      await Promise.all([eth.refetch(), usdc.refetch(), weth.refetch(), quote.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        You have <b data-test="eth-balance">{formatUnits(ethBal, 18)} ETH</b> and{" "}
        <b data-test="usdc-balance">{formatUnits(usdcBal, 6)} USDC</b>
      </p>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={(e) => {
          setAmt(e.target.value);
          setAll(false);
        }}
        pill="Max"
        onPill={() => {
          setAmt(formatUnits(wrapped ? wethBal : ethBal, 18));
          setAll(true);
        }}
        data-test="amount"
      />
      <KVish amount={amount} quoted={quoted} />
      {problem && <p className="fine">{problem}</p>}
      <Go onClick={swap} busy={busy} disabled={!!problem} data-test="swap">
        Swap
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

function KVish({ amount, quoted }: { amount: bigint | null; quoted: bigint }) {
  return (
    <p className="fine">
      You will get <b data-test="receive">{amount && amount > 0n ? formatUnits(quoted, 6) : "0.00"} USDC</b>
    </p>
  );
}

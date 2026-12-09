import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, maxUint256, parseUnits, type Address, type Hex } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send, type Call } from "./tx";

const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const ROUTER02: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45"; // Uniswap V3 SwapRouter02, mainnet
const QUOTER: Address = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e"; // QuoterV2, mainnet
const POOL_FEE = 100; // mainnet USDC/WETH pool fee tier, checked on chain

const wethAbi = [{ name: "deposit", type: "function", stateMutability: "payable", inputs: [], outputs: [] }] as const;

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

// WETH (20 bytes) + fee (3 bytes) + USDC (20 bytes)
function quotePath(): Hex {
  return ("0x" + WETH.slice(2) + POOL_FEE.toString(16).padStart(6, "0") + USDC.slice(2)) as Hex;
}

function safeParse(s: string): bigint | null {
  try {
    return parseUnits(s, 18);
  } catch {
    return null;
  }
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
  const weth = useReadContract({ address: WETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const allowance = useReadContract({
    address: WETH,
    abi: erc20Abi,
    functionName: "allowance",
    args: [safe, ROUTER02],
  });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const ethBal = eth.data?.value ?? 0n;
  const wethBal = weth.data ?? 0n;
  const usdcBal = usdc.data ?? 0n;
  const allowanceVal = allowance.data ?? 0n;

  const total = ethBal + wethBal; // ETH + WETH the wallet can put in
  const amount: bigint | null =
    /^\d*\.?\d*$/.test(amt) && amt !== "" && amt !== "." ? (all ? total : safeParse(amt)) : null;

  const quote = useReadContract({
    address: QUOTER,
    abi: quoterAbi,
    functionName: "quoteExactInput",
    args: amount && amount > 0n ? [quotePath(), amount] : undefined,
    query: { enabled: amount !== null && amount > 0n },
  });
  const quoted: bigint = quote.data?.amountOut ?? 0n;

  // Slippage: at most 1% worse than the quote shown on the page.
  const minOut = quoted > 0n ? (quoted * 9900n) / 10000n : 0n;
  const wrap = amount !== null ? (amount > wethBal ? amount - wethBal : 0n) : 0n;
  const approveNeeded = allowanceVal < (amount ?? 0n);

  let problem: string | null = null;
  if (total === 0n) problem = "No ETH in the wallet.";
  else if (amt === "") problem = null;
  else if (amount === null) problem = "Enter an amount.";
  else if (amount === 0n) problem = "Enter an amount.";
  else if (amount > total) problem = "Not enough ETH.";
  else if (amount > 0n && quote.isError) problem = "Could not get a quote from the chain.";
  else if (amount > 0n && quote.isLoading) problem = "Getting a quote…";
  else if (amount > 0n && quoted === 0n) problem = "No route to USDC right now.";

  async function swap() {
    if (amount === null || amount === 0n || problem) return;
    setBusy(true);
    setMsg(null);
    try {
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 120);
      const calls: Call[] = [];
      if (wrap > 0n) {
        calls.push({ to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: wrap });
      }
      if (approveNeeded) {
        calls.push({
          to: WETH,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [ROUTER02, maxUint256],
          }),
        });
      }
      calls.push({
        to: ROUTER02,
        data: encodeFunctionData({
          abi: routerAbi,
          functionName: "exactInputSingle",
          args: [
            {
              tokenIn: WETH,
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
      });
      await send(calls); // one signature for wrap + approve + swap
      setMsg({ ok: true, text: `Swapped ${formatUnits(amount, 18)} ETH for about ${formatUnits(quoted, 6)} USDC.` });
      setAmt("");
      setAll(false);
      await Promise.all([eth.refetch(), weth.refetch(), usdc.refetch(), allowance.refetch(), quote.refetch()]);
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
          setAmt(formatUnits(total, 18));
          setAll(true);
        }}
        data-test="amount"
      />
      <p className="fine">
        You will get{" "}
        <b data-test="receive">{amount !== null && amount > 0n && quoted > 0n ? formatUnits(quoted, 6) : "0.00"} USDC</b>
      </p>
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

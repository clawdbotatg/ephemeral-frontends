import { useEffect, useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const ROUTER: Address = "0xE592427A0AEce92De3Edee1F18E0157C05861564";
const QUOTER: Address = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e";
const FEE = 500; // 0.05% WETH/USDC pool

const quoterAbi = [
  {
    type: "function",
    name: "quoteExactInputSingle",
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
          { name: "sqrtPriceLimitX96", type: "uint160" },
        ],
      },
    ],
    outputs: [
      { name: "amountOut", type: "uint256" },
      { name: "sqrtPriceX96After", type: "uint160" },
      { name: "initializedTicksCrossed", type: "uint32" },
      { name: "gasEstimate", type: "uint256" },
    ],
  },
] as const;

const routerAbi = [
  {
    type: "function",
    name: "exactInputSingle",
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

// "1.5" → wei, exact string math, never floats. null when invalid.
function toWei(s: string, decimals: number): bigint | null {
  if (!/^\d*\.?\d*$/.test(s) || s === "" || s === ".") return null;
  try {
    return parseUnits(s === "." ? "0" : s, decimals);
  } catch {
    return null;
  }
}

// Trim trailing zeros to at most `d` decimals, keeping the raw string exact.
function trim(s: string, d: number): string {
  if (!s.includes(".")) return s;
  return s.slice(0, s.indexOf(".") + 1 + d).replace(/0+$/, "").replace(/\.$/, "");
}

export default function App() {
  return (
    <Gate title="Swap">
      {({ address, chainId }) =>
        chainId === 1 ? <Swap safe={address} /> : <Only app="Swap" nets={[1]} />
      }
    </Gate>
  );
}

function Swap({ safe }: { safe: Address }) {
  const client = useClient();

  const eth = useBalance({ address: safe });
  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  const [amt, setAmt] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(amt), 300);
    return () => clearTimeout(t);
  }, [amt]);

  const amountWei = toWei(amt, 18); // what is in the box right now
  const quoteWei = toWei(debounced, 18); // debounced, what the quote is for
  const haveEth = eth.data?.value ?? 0n;
  const haveUsdc = usdc.data ?? 0n;

  const quote = useQuery({
    queryKey: ["quote", safe, quoteWei?.toString()],
    enabled: quoteWei !== null && quoteWei > 0n,
    queryFn: async (): Promise<bigint> => {
      const out = await client.readContract({
        address: QUOTER,
        abi: quoterAbi,
        functionName: "quoteExactInputSingle",
        args: [
          {
            tokenIn: WETH,
            tokenOut: USDC,
            amountIn: quoteWei as bigint,
            fee: FEE,
            sqrtPriceLimitX96: 0n,
          },
        ],
      });
      return out[0];
    },
  });

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let problem: string | null = null;
  if (amt !== "") {
    if (amountWei === null) problem = "Enter a valid amount.";
    else if (amountWei <= 0n) problem = "Enter an amount.";
    else if (amountWei > haveEth) problem = "Not enough ETH.";
    else if (quoteWei !== null && quoteWei === amountWei && quoteWei > 0n && quote.isError)
      problem = "No liquidity for this amount — try a smaller one.";
  }

  async function doSwap() {
    if (amountWei === null || amountWei <= 0n) return;
    setBusy(true);
    setMsg(null);
    try {
      // Fresh quote right before sending; minOut is 1% below it, so a bad
      // price reverts instead of paying out less.
      const out = await client.readContract({
        address: QUOTER,
        abi: quoterAbi,
        functionName: "quoteExactInputSingle",
        args: [
          {
            tokenIn: WETH,
            tokenOut: USDC,
            amountIn: amountWei,
            fee: FEE,
            sqrtPriceLimitX96: 0n,
          },
        ],
      });
      const minOut = (out[0] * 9900n) / 10000n;
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200);
      const calls: Call[] = [
        {
          to: ROUTER,
          value: amountWei,
          data: encodeFunctionData({
            abi: routerAbi,
            functionName: "exactInputSingle",
            args: [
              {
                tokenIn: WETH,
                tokenOut: USDC,
                fee: FEE,
                recipient: safe,
                deadline,
                amountIn: amountWei,
                amountOutMinimum: minOut,
                sqrtPriceLimitX96: 0n,
              },
            ],
          }),
        },
      ];
      await send(calls);
      setMsg({ ok: true, text: `Swapped ${amt} ETH for USDC.` });
      setAmt("");
      setDebounced("");
      await Promise.all([eth.refetch(), usdc.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const quotedUsdc: bigint = quote.data ?? 0n;
  const receive =
    quotedUsdc > 0n ? `${trim(formatUnits(quotedUsdc, 6), 2)} USDC` : "—";

  return (
    <div className="stack">
      <p className="fine">
        <b data-test="eth-balance">{trim(formatUnits(haveEth, 18), 6)} ETH</b>
      </p>
      <p className="fine">
        <b data-test="usdc-balance">{trim(formatUnits(haveUsdc, 6), 2)} USDC</b>
      </p>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => {
          setAmt(e.target.value);
          setMsg(null);
        }}
        pill="Max"
        onPill={() => setAmt(trim(formatUnits(haveEth, 18), 6))}
        data-test="amount"
      />
      <p className="fine">
        You receive <b data-test="receive">{receive}</b>
      </p>
      {amt !== "" && problem && <p className="err">{problem}</p>}
      <Go onClick={doSwap} busy={busy} disabled={!!problem || amountWei === null} data-test="swap">
        Swap
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

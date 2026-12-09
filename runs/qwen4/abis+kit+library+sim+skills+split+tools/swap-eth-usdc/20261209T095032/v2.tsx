import { useEffect, useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, parseEther, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, KV, Only, Result } from "./ui";
import { errText, send, useClient } from "./tx";

const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const ROUTER: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45"; // Uniswap V3 SwapRouter02
const QUOTER: Address = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e"; // Uniswap V3 QuoterV2
const FEE = 500; // ETH/USDC 0.05% pool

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
    type: "function",
    name: "quoteExactInputSingle",
    stateMutability: "view",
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

const SLIPPAGE_BPS = 9900n; // keep at least 99% of the quote

export default function App() {
  return (
    <Gate title="Swap ETH for USDC">
      {({ address, chainId }) => (chainId === 1 ? <Swap safe={address} /> : <Only app="Swap ETH for USDC" nets={[1]} />)}
    </Gate>
  );
}

function Swap({ safe }: { safe: Address }) {
  const client = useClient();

  const eth = useBalance({ address: safe });
  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });

  const [amt, setAmt] = useState("");
  const [debounced, setDebounced] = useState("");
  const [nonce, setNonce] = useState(0); // bump to refresh the quote after a swap
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(amt), 300);
    return () => clearTimeout(t);
  }, [amt]);

  const trimmed = debounced.trim();
  const shaped = /^\d+(\.\d+)?$/.test(trimmed) || /^\.\d+$/.test(trimmed);

  let amountIn = 0n;
  let badNumber = false;
  if (shaped) {
    try {
      amountIn = parseEther(trimmed);
    } catch {
      badNumber = true;
    }
  }

  const quote = useQuery<bigint>({
    queryKey: ["quote", safe, amountIn.toString(), nonce],
    enabled: amountIn > 0n && !badNumber,
    queryFn: async () => {
      const r = await client.simulateContract({
        address: QUOTER,
        abi: quoterAbi,
        functionName: "quoteExactInputSingle",
        args: [{ tokenIn: WETH, tokenOut: USDC, amountIn, fee: FEE, sqrtPriceLimitX96: 0n }],
      });
      return r.result[0];
    },
  });

  const ethHave = eth.data?.value ?? 0n;
  const usdcHave = usdc.data ?? 0n;
  const out = quote.data;
  const minOut = out !== undefined ? (out * SLIPPAGE_BPS) / 10000n : 0n;

  let problem: string | null = null;
  if (badNumber) problem = "That is not a number.";
  else if (amountIn > 0n && amountIn > ethHave) problem = "Not enough ETH.";
  else if (amountIn > 0n && quote.isError) problem = "No route found for this amount.";

  const ready = shaped && amountIn > 0n && !badNumber && out !== undefined && out > 0n && !problem;

  async function doSwap() {
    const outMin = out !== undefined && out > 0n ? (out * SLIPPAGE_BPS) / 10000n : undefined;
    if (!ready || outMin === undefined) return;
    setBusy(true);
    setMsg(null);
    try {
      await send([
        {
          to: ROUTER,
          value: amountIn,
          data: encodeFunctionData({
            abi: routerAbi,
            functionName: "exactInputSingle",
            args: [
              {
                tokenIn: WETH,
                tokenOut: USDC,
                fee: FEE,
                recipient: safe,
                amountIn,
                amountOutMinimum: outMin,
                sqrtPriceLimitX96: 0n,
              },
            ],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Swapped ${amt.trim()} ETH for USDC.` });
      setAmt("");
      setDebounced("");
      setNonce(n => n + 1);
      await Promise.all([eth.refetch(), usdc.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const rate =
    out !== undefined && out > 0n && amountIn > 0n
      ? (Number(formatUnits(out, 6)) / Number(formatUnits(amountIn, 18))).toFixed(2)
      : null;

  return (
    <div className="stack">
      <p className="fine">
        <b data-test="eth-balance">{Number(formatUnits(ethHave, 18)).toFixed(4)} ETH</b>
      </p>
      <p className="fine">
        <b data-test="usdc-balance">{Number(formatUnits(usdcHave, 6)).toFixed(2)} USDC</b>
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
        data-test="amount"
      />

      {amt.trim() !== "" && (
        <p className="fine">
          You will get{" "}
          <b data-test="receive">
            {out !== undefined ? `${Number(formatUnits(out, 6)).toFixed(2)} USDC` : "—"}
          </b>
        </p>
      )}

      {out !== undefined && out > 0n && (
        <KV
          rows={[
            ["Route", "ETH → USDC · Uniswap V3 0.05%"],
            ["Rate", rate !== null ? `${rate} USDC per ETH` : "—"],
            ["Minimum received", `${Number(formatUnits(minOut, 6)).toFixed(2)} USDC (1% slippage)`],
          ]}
        />
      )}

      {problem && <p className="err">{problem}</p>}

      <Go onClick={doSwap} busy={busy} disabled={!ready} data-test="swap">
        Swap
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

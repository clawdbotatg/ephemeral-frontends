import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint160,
  maxUint256,
  parseUnits,
  type Address,
} from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const ROUTER: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45"; // Uniswap V3 SwapRouter02, mainnet
const QUOTER: Address = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e"; // Uniswap V3 QuoterV2, mainnet
const FEE = 500; // 0.05% pool, ETH/USDC

const routerAbi = [
  {
    type: "function",
    name: "exactInputSingle",
    stateMutability: "payable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        internalType: "struct ISwapRouter.ExactInputSingleParams",
        components: [
          { name: "tokenIn", type: "address", internalType: "address" },
          { name: "tokenOut", type: "address", internalType: "address" },
          { name: "fee", type: "uint24", internalType: "uint24" },
          { name: "recipient", type: "address", internalType: "address" },
          { name: "amountIn", type: "uint256", internalType: "uint256" },
          { name: "amountOutMinimum", type: "uint256", internalType: "uint256" },
          { name: "sqrtPriceLimitX96", type: "uint160", internalType: "uint160" },
        ],
      },
    ],
    outputs: [{ name: "amountOut", type: "uint256", internalType: "uint256" }],
  },
  {
    type: "function",
    name: "unwrapWETH9",
    stateMutability: "payable",
    inputs: [
      { name: "amountMinimum", type: "uint256", internalType: "uint256" },
      { name: "recipient", type: "address", internalType: "address" },
    ],
    outputs: [],
  },
] as const;

const quoterAbi = [
  {
    type: "function",
    name: "quoteExactInputSingle",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        internalType: "struct IQuoterV2.QuoteExactInputSingleParams",
        components: [
          { name: "tokenIn", type: "address", internalType: "address" },
          { name: "tokenOut", type: "address", internalType: "address" },
          { name: "amountIn", type: "uint256", internalType: "uint256" },
          { name: "fee", type: "uint24", internalType: "uint24" },
          { name: "sqrtPriceLimitX96", type: "uint160", internalType: "uint160" },
        ],
      },
    ],
    outputs: [
      { name: "amountOut", type: "uint256", internalType: "uint256" },
      { name: "sqrtPriceX96After", type: "uint160", internalType: "uint160" },
      { name: "initializedTicksCrossed", type: "uint32", internalType: "uint32" },
      { name: "gasEstimate", type: "uint256", internalType: "uint256" },
    ],
  },
] as const;

/** Keep at most this many decimals: no float ever touches an on-chain amount. */
function roundStr(s: string, decimals: number): string {
  const clean = s.trim().replace(",", ".");
  if (decimals <= 0) {
    const dot = clean.indexOf(".");
    return dot === -1 ? clean : clean.slice(0, dot);
  }
  return clean.includes(".") ? clean.slice(0, clean.indexOf(".") + decimals + 1) : clean;
}

export default function App() {
  return <Gate title="Swap">{({ address, chainId }) => (chainId === 1 ? <Swap safe={address} /> : <Only app="Swap" nets={[1]} />)}</Gate>;
}

function Swap({ safe }: { safe: Address }) {
  const client = useClient();
  const eth = useBalance({ address: safe });
  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [done, setDone] = useState<{ usdc: bigint; spent: bigint } | null>(null);

  let amount = 0n;
  let parseError: string | null = null;
  try {
    if (amt.trim() !== "") amount = parseUnits(roundStr(amt, 18), 18);
  } catch {
    parseError = "Enter a number.";
  }

  // Live quote from the chain (QuoterV2), refreshed as the user types.
  const q = useQuery({
    queryKey: ["quote", amt, amount.toString()],
    queryFn: async () => {
      const r = await client.simulateContract({
        address: QUOTER,
        abi: quoterAbi,
        functionName: "quoteExactInputSingle",
        args: [{ tokenIn: WETH, tokenOut: USDC, amountIn: amount, fee: FEE, sqrtPriceLimitX96: 0n }],
        account: safe,
      });
      return r.result[0];
    },
    enabled: amount > 0n,
  });

  const quote = q.data;
  const ethHave = eth.data?.value ?? 0n;
  const usdcHave = usdc.data ?? 0n;

  const rate = quote !== undefined && amount > 0n ? (Number(quote) * 1e12) / Number(amount) : null;
  const receiveText =
    q.isError || (quote !== undefined && quote === 0n)
      ? "No route"
      : quote === undefined
        ? "—"
        : `${formatUnits(quote, 6)} USDC`;

  let problem = parseError;
  if (!problem && amt.trim() !== "" && amount <= 0n) problem = "Enter an amount.";
  if (!problem && amount > 0n && amount > ethHave) problem = "Not enough ETH.";
  if (!problem && amount > 0n && q.isError) problem = "No pool route for this amount.";
  if (!problem && amount > 0n && quote === 0n) problem = "No pool route for this amount.";

  async function swap() {
    if (!q.data || q.data === 0n) return;
    // Fail rather than give more than 1% less than what was shown.
    const minOut = (q.data * 99n) / 100n;
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
    const shown = quote;
    setBusy(true);
    setMsg(null);
    try {
      await send([
        {
          to: ROUTER,
          value: amount,
          data: encodeFunctionData({
            abi: routerAbi,
            functionName: "exactInputSingle",
            args: [
              {
                tokenIn: WETH,
                tokenOut: USDC,
                fee: FEE,
                recipient: ROUTER, // USDC comes back to the router, which unwraps any change
                amountIn: amount,
                amountOutMinimum: minOut,
                sqrtPriceLimitX96: maxUint160, // no price cap: the minimum amountOut is the protection
              },
            ],
          }),
        },
        { to: ROUTER, data: encodeFunctionData({ abi: routerAbi, functionName: "unwrapWETH9", args: [maxUint256, safe] }) },
        { to: WETH, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [safe, amount] }) },
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [safe, minOut] }) },
      ]);
      setDone({ usdc: shown, spent: amount });
      setAmt("");
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
      q.refetch();
      eth.refetch();
      usdc.refetch();
    }
  }

  return (
    <div className="stack">
      <Net chainId={1} />
      <p className="fine">
        ETH <b data-test="eth-balance">{formatUnits(ethHave, 18)} ETH</b>
        {" · "}USDC <b data-test="usdc-balance">{formatUnits(usdcHave, 6)} USDC</b>
      </p>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => {
          setAmt(e.target.value.replace(",", "."));
          setDone(null);
        }}
        data-test="amount"
      />
      <p>
        You get <b data-test="receive">{receiveText}</b>
        {rate !== null && <span className="fine"> · rate 1 ETH = {rate.toFixed(2)} USDC</span>}
      </p>
      {problem && <p className="err">{problem}</p>}
      <Go onClick={swap} busy={busy} disabled={!!problem}>
        Swap
      </Go>
      <div data-test="result">
        {done ? (
          <Result msg={{ ok: true, text: `Swapped ${formatUnits(done.spent, 18)} ETH for ${formatUnits(done.usdc, 6)} USDC.` }} />
        ) : (
          <Result msg={msg} />
        )}
      </div>
    </div>
  );
}

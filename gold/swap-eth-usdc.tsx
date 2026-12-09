import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatEther, formatUnits, parseAbi, parseEther, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send, useClient } from "./tx";

const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const ROUTER: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45"; // SwapRouter02
const QUOTER: Address = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e"; // QuoterV2
const FEE = 500;
const quoterAbi = parseAbi(["function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) p) returns (uint256 amountOut, uint160, uint32, uint256)"]);
const routerAbi = parseAbi(["function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) p) payable returns (uint256)"]);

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
  let amount = 0n;
  try {
    amount = parseEther(amt);
  } catch {}
  const quote = useQuery({
    queryKey: ["quote", amount.toString()],
    enabled: amount > 0n,
    queryFn: async () => (await client.simulateContract({ address: QUOTER, abi: quoterAbi, functionName: "quoteExactInputSingle", args: [{ tokenIn: WETH, tokenOut: USDC, amountIn: amount, fee: FEE, sqrtPriceLimitX96: 0n }] })).result[0],
  });
  const have = eth.data?.value ?? 0n;
  const out = amount > 0n ? quote.data : undefined;
  const problem = amount <= 0n ? "Enter an amount." : amount > have ? "Not enough ETH." : out === undefined ? "Getting a price…" : null;

  async function swap() {
    if (out === undefined) return;
    setBusy(true);
    setMsg(null);
    try {
      const data = encodeFunctionData({ abi: routerAbi, functionName: "exactInputSingle", args: [{ tokenIn: WETH, tokenOut: USDC, fee: FEE, recipient: safe, amountIn: amount, amountOutMinimum: (out * 99n) / 100n, sqrtPriceLimitX96: 0n }] });
      await send([{ to: ROUTER, data, value: amount }]);
      setMsg({ ok: true, text: `Swapped ${amt} ETH.` });
      setAmt("");
      await Promise.all([eth.refetch(), usdc.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="fine"><b data-test="eth-balance">{formatEther(have)} ETH</b></p>
      <p className="fine"><b data-test="usdc-balance">{formatUnits(usdc.data ?? 0n, 6)} USDC</b></p>
      <Box placeholder="0.0" inputMode="decimal" unit="ETH" value={amt} onChange={e => setAmt(e.target.value)} data-test="amount" />
      <p className="fine">You get <b data-test="receive">{out !== undefined ? formatUnits(out, 6) : "…"} USDC</b></p>
      <Go onClick={swap} busy={busy} disabled={!!problem} data-test="swap">Swap</Go>
      <div data-test="result"><Result msg={msg} /></div>
    </div>
  );
}

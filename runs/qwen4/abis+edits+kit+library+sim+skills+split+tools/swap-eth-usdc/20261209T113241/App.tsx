import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // mainnet, 6 decimals
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const ROUTER: Address = "0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D"; // Uniswap V2 Router02
const PATH = [WETH, USDC] as const;

const routerAbi = [
  {
    inputs: [{ name: "amountIn", type: "uint256" }, { name: "path", type: "address[]" }],
    name: "getAmountsOut",
    outputs: [{ name: "amounts", type: "uint256[]" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { name: "amountOutMin", type: "uint256" },
      { name: "path", type: "address[]" },
      { name: "to", type: "address" },
      { name: "deadline", type: "uint256" },
    ],
    name: "swapExactETHForTokens",
    outputs: [{ name: "amounts", type: "uint256[]" }],
    stateMutability: "payable",
    type: "function",
  },
] as const;

export default function App() {
  return (
    <Gate title="Swap ETH for USDC">
      {({ address, chainId }) => (chainId === 1 ? <Swap safe={address} /> : <Only app="Swap ETH for USDC" nets={[1]} />)}
    </Gate>
  );
}

function Swap({ safe }: { safe: Address }) {
  const eth = useBalance({ address: safe });
  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  // Whole coins -> wei, string math only. Rejects anything unparseable.
  let amountWei = 0n;
  let parseError = false;
  if (amt !== "") {
    try {
      amountWei = parseUnits(amt, 18);
    } catch {
      parseError = true;
    }
  }

  const ethBal = eth.data?.value ?? 0n;
  const usdcBal = usdc.data ?? 0n;

  // Quote, re-read as the user types.
  const quote = useReadContract({
    address: ROUTER,
    abi: routerAbi,
    functionName: "getAmountsOut",
    args: amountWei > 0n ? [amountWei, [...PATH]] : undefined,
    query: { enabled: amountWei > 0n },
  });
  const amounts = quote.data;
  const quoteUsdc = amounts && amounts.length > 1 ? amounts[1] : undefined;

  let problem: string | null = null;
  if (parseError) problem = "Enter a valid amount.";
  else if (amt === "") problem = "Enter an amount.";
  else if (amountWei <= 0n) problem = "Enter an amount.";
  else if (amountWei > ethBal) problem = "Not enough ETH.";
  else if (quoteUsdc === undefined) problem = "No price available.";

  async function swap() {
    if (!quoteUsdc) return;
    setBusy(true);
    setMsg(null);
    try {
      // Fail rather than give more than 1% less than the quoted amount.
      const amountOutMin = (quoteUsdc * 99n) / 100n;
      await send([
        {
          to: ROUTER,
          value: amountWei,
          data: encodeFunctionData({
            abi: routerAbi,
            functionName: "swapExactETHForTokens",
            args: [amountOutMin, [...PATH], safe, 99999999999n],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Swapped ${amt} ETH for about ${formatUnits(quoteUsdc, 6)} USDC.` });
      setAmt("");
      await Promise.all([eth.refetch(), usdc.refetch(), quote.refetch()]);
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
      <h2>Swap ETH → USDC</h2>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        data-test="amount"
      />
      <p className="fine">
        You will get <b data-test="receive">{quoteUsdc !== undefined ? `${formatUnits(quoteUsdc, 6)} USDC` : "—"}</b>
      </p>
      {amt !== "" && problem && <p className="err">{problem}</p>}
      <Go onClick={swap} busy={busy} disabled={!!problem} data-test="swap">
        Swap
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

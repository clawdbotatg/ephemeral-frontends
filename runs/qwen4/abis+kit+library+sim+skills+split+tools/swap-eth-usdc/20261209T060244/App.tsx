import { useEffect, useMemo, useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  parseUnits,
  type Address,
} from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Only, Result } from "./ui";
import { errText, send } from "./tx";

const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 decimals
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const ROUTER: Address = "0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D"; // Uniswap V2 Router02

const wethAbi = [
  {
    type: "function",
    name: "deposit",
    stateMutability: "payable",
    inputs: [],
    outputs: [],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "value", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

const routerAbi = [
  {
    type: "function",
    name: "getAmountsOut",
    stateMutability: "view",
    inputs: [
      { name: "amountIn", type: "uint256" },
      { name: "path", type: "address[]" },
    ],
    outputs: [{ name: "amounts", type: "uint256[]" }],
  },
  {
    type: "function",
    name: "swapExactTokensForTokens",
    stateMutability: "nonpayable",
    inputs: [
      { name: "amountIn", type: "uint256" },
      { name: "amountOutMin", type: "uint256" },
      { name: "path", type: "address[]" },
      { name: "to", type: "address" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [{ name: "amounts", type: "uint256[]" }],
  },
] as const;

const PATH = [WETH, USDC] as const;

// small wei reserve so the wallet can still pay for the batch
const GAS_BUFFER = 1000000000000000n; // 0.001 ETH

export default function App() {
  return (
    <Gate title="ETH → USDC">
      {({ address, chainId }) =>
        chainId === 1 ? (
          <Swap safe={address} />
        ) : (
          <Only app="ETH → USDC" nets={[1]} />
        )
      }
    </Gate>
  );
}

function Swap({ safe }: { safe: Address }) {
  const eth = useBalance({ address: safe });
  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  const [amt, setAmt] = useState("");
  const [debounced, setDebounced] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  // debounce the quote so typing does not spam the chain
  useEffect(() => {
    const t = setTimeout(() => setDebounced(amt), 350);
    return () => clearTimeout(t);
  }, [amt]);

  const ethBal = eth.data?.value ?? 0n;
  const usdcBal = usdc.data ?? 0n;
  const spendable = ethBal > GAS_BUFFER ? ethBal - GAS_BUFFER : ethBal;

  // the amount actually sent, and the amount the quote is for, are the same
  let sendWei = 0n;
  let parseError: string | null = null;
  try {
    const trimmed = amt.trim();
    if (trimmed !== "") sendWei = parseUnits(trimmed, 18);
  } catch {
    parseError = "Enter a valid amount.";
  }

  let quoteWei = 0n;
  try {
    const trimmed = debounced.trim();
    if (trimmed !== "") quoteWei = parseUnits(trimmed, 18);
  } catch {
    quoteWei = 0n;
  }

  const quote = useReadContract({
    address: ROUTER,
    abi: routerAbi,
    functionName: "getAmountsOut",
    args: [quoteWei, PATH],
    query: { enabled: quoteWei > 0n },
  });

  const amounts = quote.data;
  const received = amounts && amounts.length > 1 ? amounts[1] : 0n;

  // fail rather than give more than 1% less than what is shown
  const minOut = (received * 99n) / 100n;

  const settled = debounced === amt.trim();

  let problem: string | null = null;
  if (parseError) problem = parseError;
  else if (amt.trim() === "") problem = "Enter an amount.";
  else if (sendWei <= 0n) problem = "Enter an amount.";
  else if (sendWei > spendable) problem = "Not enough ETH.";
  else if (quote.isError) problem = "Could not get a quote.";
  else if (received === 0n) problem = "No quote for this amount.";
  const disabled = !!problem || !settled;

  const rate =
    sendWei > 0n && received > 0n
      ? Number(formatUnits(received, 6)) / Number(formatUnits(sendWei, 18))
      : null;

  async function swap() {
    if (disabled || !amounts) return;
    setBusy(true);
    setMsg(null);
    try {
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200);
      await send([
        { to: WETH, data: "0x", value: sendWei },
        {
          to: WETH,
          data: encodeFunctionData({
            abi: wethAbi,
            functionName: "approve",
            args: [ROUTER, sendWei],
          }),
        },
        {
          to: ROUTER,
          data: encodeFunctionData({
            abi: routerAbi,
            functionName: "swapExactTokensForTokens",
            args: [sendWei, minOut, [...PATH], safe, deadline],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Swapped ${amt.trim()} ETH for ${formatUnits(received, 6)} USDC.` });
      setAmt("");
      setDebounced("");
      await Promise.all([eth.refetch(), usdc.refetch(), quote.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const rateText = useMemo(
    () => (rate === null ? "—" : `${rate.toFixed(2)} USDC per ETH`),
    [rate]
  );

  return (
    <div className="stack">
      <KV
        rows={[
          ["ETH", `${formatUnits(ethBal, 18)} ETH`],
          ["USDC", `${formatUnits(usdcBal, 6)} USDC`],
        ]}
      />
      <p className="fine">
        You have <b data-test="eth-balance">{formatUnits(ethBal, 18)} ETH</b> and{" "}
        <b data-test="usdc-balance">{formatUnits(usdcBal, 6)} USDC</b>
      </p>

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        pill="Max"
        onPill={() => setAmt(formatUnits(spendable, 18))}
        data-test="amount"
      />

      <p className="fine">
        You will get <b data-test="receive">{formatUnits(received, 6)} USDC</b>
      </p>

      <KV
        rows={[
          ["Rate", rateText],
          ["Minimum received", `${formatUnits(minOut, 6)} USDC`],
        ]}
      />

      {problem && <p className="err">{problem}</p>}

      <Go onClick={swap} busy={busy} disabled={disabled} data-test="swap">
        Swap
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

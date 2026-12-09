import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseUnits,
  type Address,
} from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

// Ethereum mainnet, verified by reads on this chain
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 decimals
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; // pool token0 is WETH
const POOL_FEE = 3000;
const ROUTER: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45"; // Uniswap V3 SwapRouter02, mainnet
const QUOTER: Address = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e"; // QuoterV2, mainnet
const ETH_FEED: Address = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"; // Chainlink ETH/USD, 8 decimals

const GAS_BUFFER = 500000000000000n; // 0.0005 ETH kept back for gas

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

const feedAbi = [
  {
    type: "function",
    name: "latestRoundData",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
  },
] as const;

function usd(number: number | undefined): string | null {
  if (number === undefined || !Number.isFinite(number)) return null;
  return number >= 1000
    ? "$" + (number / 1000).toFixed(1) + "k"
    : "$" + number.toFixed(2);
}

export default function App() {
  return (
    <Gate title="Swap ETH to USDC">
      {({ address, chainId }) =>
        chainId === 1 ? <Swap safe={address} /> : <Only app="Swap ETH to USDC" nets={[1]} />
      }
    </Gate>
  );
}

function Swap({ safe }: { safe: Address }) {
  const eth = useBalance({ address: safe });
  const usdcBal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });

  const feed = useReadContract({ address: ETH_FEED, abi: feedAbi, functionName: "latestRoundData" });
  const ethPrice = feed.data && feed.data[1] > 0n ? Number(formatUnits(feed.data[1], 8)) : undefined;

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let amount = 0n;
  let badAmount = false;
  try {
    if (amt.trim() !== "") amount = parseUnits(amt.trim(), 18);
  } catch {
    badAmount = true;
  }

  const have = eth.data?.value ?? 0n;
  const haveUsdc = usdcBal.data ?? 0n;

  // Live quote from the chain (QuoterV2 over the WETH/USDC 0.05% pool)
  const quote = useReadContract({
    address: QUOTER,
    abi: quoterAbi,
    functionName: "quoteExactInputSingle",
    args: [
      { tokenIn: WETH, tokenOut: USDC, amountIn: amount, fee: POOL_FEE, sqrtPriceLimitX96: 0n },
    ],
    query: { enabled: amount > 0n && !badAmount },
  });
  const quoted = quote.data?.[0];

  const tooMuch = amount > have;
  const notEnoughGas = amount > 0n && have >= amount && amount + GAS_BUFFER > have;
  const problem =
    amt.trim() === "" || badAmount
      ? "Enter an amount."
      : amount <= 0n
        ? "Enter an amount."
        : tooMuch
          ? "Not enough ETH."
          : notEnoughGas
            ? "Leave a little ETH for gas."
            : amount > 0n && quote.isError
              ? "No quote for this amount right now."
              : null;

  // Enforce the displayed rate: revert if the swap pays less than 99% of the quote.
  const minOut = quoted !== undefined ? (quoted * 9900n) / 10000n : 0n;

  function refetchAll() {
    void eth.refetch();
    void usdcBal.refetch();
    void quote.refetch();
  }

  async function doSwap() {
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
                fee: POOL_FEE,
                recipient: safe,
                amountIn: amount,
                amountOutMinimum: minOut,
                sqrtPriceLimitX96: 0n,
              },
            ],
          }),
        },
      ]);
      const got = quoted !== undefined ? formatUnits(quoted, 6) : amt;
      setMsg({ ok: true, text: `Swapped ${amt} ETH for ${got} USDC.` });
      setAmt("");
      setAll(false);
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
      refetchAll();
    } finally {
      setBusy(false);
    }
  }

  const usdEth = ethPrice !== undefined ? usd(Number(formatUnits(have, 18)) * ethPrice) : null;
  const usdUsdc = ethPrice !== undefined ? usd(Number(formatUnits(haveUsdc, 6)) * ethPrice) : null;
  const usdReceive = ethPrice !== undefined && quoted !== undefined ? usd(Number(formatUnits(quoted, 6)) * ethPrice) : null;

  return (
    <div className="stack">
      <p className="fine">
        <span>
          <b data-test="eth-balance">{formatUnits(have, 4)} ETH</b>
          {usdEth ? ` ≈ ${usdEth}` : ""}
        </span>
      </p>
      <p className="fine">
        <span>
          <b data-test="usdc-balance">{formatUnits(haveUsdc, 4)} USDC</b>
          {usdUsdc ? ` ≈ ${usdUsdc}` : ""}
        </span>
      </p>
      {ethPrice === undefined && <p className="fine">ETH price unavailable.</p>}

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => {
          setAmt(e.target.value);
          setAll(false);
        }}
        pill="Max"
        pillOff={have <= GAS_BUFFER}
        onPill={() => {
          setAmt(formatUnits(have > GAS_BUFFER ? have - GAS_BUFFER : 0n, 18));
          setAll(true);
        }}
        data-test="amount"
      />

      {amt.trim() !== "" && (
        <p className="fine">
          You receive about <b data-test="receive">{quote.isLoading || quote.data === undefined ? "…" : `${formatUnits(quote.data[0], 4)} USDC`}</b>
          {usdReceive ? ` ≈ ${usdReceive}` : ""}
        </p>
      )}
      {amt.trim() !== "" && problem && <p className="fine">{problem}</p>}

      <Go
        onClick={doSwap}
        busy={busy}
        disabled={!!problem || quoted === undefined}
        data-test="swap"
      >
        Swap
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

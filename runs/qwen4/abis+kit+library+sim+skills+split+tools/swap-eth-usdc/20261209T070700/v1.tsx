import { useMemo, useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Net, Only, Result } from "./ui";
import { errText, send, type Call } from "./tx";

const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // Ethereum, 6 decimals
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; // tokenIn as an address; ETH rides in value
const ROUTER: Address = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45"; // Uniswap V3 SwapRouter02
const QUOTER: Address = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e"; // QuoterV2
const POOL: Address = "0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640"; // WETH/USDC 0.05%
const FEE = 500; // uint24, the 0.05% pool — read from the V3 factory
const GAS_BUFFER = 3_000_000_000_000_000n; // 0.003 ETH kept back for gas

const erc20 = erc20Abi;

// SwapRouter02.ExactInputSingleParams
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

// QuoterV2.QuoteExactInputSingleParams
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

export default function App() {
  return (
    <Gate title="Swap ETH for USDC">
      {({ address, chainId }) =>
        chainId === 1 ? (
          <Swap safe={address} chainId={chainId} />
        ) : (
          <Only app="Swap ETH for USDC" nets={[1]} />
        )
      }
    </Gate>
  );
}

function Swap({ safe, chainId }: { safe: Address; chainId: number }) {
  const eth = useBalance({ address: safe });
  const usdc = useReadContract({ address: USDC, abi: erc20, functionName: "balanceOf", args: [safe] });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  // String → bigint only. No float ever touches a number that goes on chain.
  const amountIn = useMemo(() => {
    if (!/^\d*\.?\d*$/.test(amt) || amt === "" || amt === ".") return null;
    try {
      const v = parseUnits(amt || "0", 18);
      return v;
    } catch {
      return null;
    }
  }, [amt]);

  const quote = useReadContract({
    address: QUOTER,
    abi: quoterAbi,
    functionName: "quoteExactInputSingle",
    args: [
      {
        tokenIn: WETH,
        tokenOut: USDC,
        amountIn: amountIn ?? 0n,
        fee: FEE,
        sqrtPriceLimitX96: 0n,
      },
    ],
    query: { enabled: amountIn !== null && amountIn > 0n },
  });

  const amountOut = quote.data ? quote.data[0] : 0n;
  const minOut = (amountOut * 99n) / 100n; // exact 1% floor, bigint math

  const ethHave = eth.data?.value ?? 0n;
  const usdcHave = usdc.data ?? 0n;

  let problem: string | null = null;
  if (amt !== "" && amountIn === null) problem = "That is not a number.";
  else if (amountIn !== null && amountIn === 0n && amt !== "") problem = "Enter an amount.";
  else if (amountIn !== null && amountIn > 0n && amountIn + GAS_BUFFER > ethHave) problem = "Not enough ETH for this amount plus gas.";
  else if (amountIn !== null && amountIn > 0n && quote.isError) problem = "No route for this amount right now.";
  else if (amountIn !== null && amountIn > 0n && !quote.data) problem = "Getting a quote…";
  else if (amountIn !== null && amountIn > 0n && amountOut === 0n) problem = "Quote came back empty.";

  function refresh() {
    eth.refetch();
    usdc.refetch();
    quote.refetch();
  }

  async function swap() {
    if (amountIn === null || amountIn === 0n) return;
    setBusy(true);
    setMsg(null);
    try {
      const q = await quote.refetch();
      const out = q.data ? q.data[0] : 0n;
      if (out === 0n) throw new Error("No quote.");
      const floor = (out * 99n) / 100n;
      const calls: Call[] = [
        {
          to: ROUTER,
          value: amountIn,
          data: encodeFunctionData({
            abi: routerAbi,
            functionName: "exactInputSingle",
            args: [
              {
                recipient: safe,
                amountIn: amountIn,
                amountOutMinimum: floor,
                sqrtPriceLimitX96: 0n,
              },
            ],
          }),
        },
      ];
      await send(calls);
      const got = formatUnits(out, 6);
      setMsg({ ok: true, text: `Swapped ${amt} ETH for up to ${got} USDC.` });
      setAmt("");
      setAll(false);
      refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <Net chainId={chainId} />
      <p className="fine">
        <b data-test="eth-balance">{formatUnits(ethHave, 18)} ETH</b> ·{" "}
        <b data-test="usdc-balance">{formatUnits(usdcHave, 6)} USDC</b>
      </p>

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
        pillOff={all}
        onPill={() => {
          const whole = ethHave > GAS_BUFFER ? ethHave - GAS_BUFFER : 0n;
          setAmt(formatUnits(whole, 18));
          setAll(true);
        }}
        data-test="amount"
      />

      <p className="fine">
        You get{" "}
        <b data-test="receive">
          {amountOut > 0n ? `${formatUnits(amountOut, 6)} USDC` : "—"}
        </b>
        {amountOut > 0n && <span> (at least {formatUnits(minOut, 6)} USDC)</span>}
      </p>
      <p className="fine">
        Pool: WETH / USDC 0.05% {POOL.slice(0, 6)}…{POOL.slice(-4)}
      </p>

      {problem && <p className="err">{problem}</p>}

      <Go
        onClick={swap}
        busy={busy}
        disabled={!!problem || busy || amountIn === null || amountIn === 0n}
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

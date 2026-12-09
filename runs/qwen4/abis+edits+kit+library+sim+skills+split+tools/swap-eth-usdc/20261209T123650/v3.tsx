import { useEffect, useState } from "react";
import {
  concat,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; // Ethereum, 18 decimals
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // Ethereum, 6 decimals
const ROUTER: Address = "0xE592427A0AEce92De3Edee1F18E0157C05861564"; // Uniswap v3 SwapRouter
const QUOTER: Address = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e"; // QuoterV2

// ETH (WETH) -> USDC, 0.30% fee tier (3000 = 0x000bb8)
const PATH: Hex = concat([WETH, "0x000bb8", USDC]);

const routerAbi = parseAbi([
  "function exactInput((bytes path, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
]);
const quoterAbi = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) view returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
]);

const GAS_KEEP = 1000000000000000n; // 0.001 ETH left for gas when Max is used

/* String-only parsing: no float ever touches an amount. */
function parseEth(v: string): bigint | null {
  const s = v.trim();
  if (!/^\d*(\.\d*)?$/.test(s) || s === "" || s === ".") return null;
  const [w, f = ""] = s.split(".");
  if (f.length > 18) return null;
  const whole = BigInt(w === "" ? "0" : w);
  const frac = BigInt((f + "000000000000000000").slice(0, 18));
  return whole * 10n ** 18n + frac;
}

function ethString(v: bigint): string {
  const whole = (v / 10n ** 18n).toString();
  const frac = (v % 10n ** 18n).toString().padStart(18, "0").slice(0, 6).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

export default function App() {
  return (
    <Gate title="ETH to USDC">
      {({ address, chainId }) =>
        chainId === 1 ? <Swap safe={address} /> : <Only app="ETH to USDC" nets={[1]} />
      }
    </Gate>
  );
}

function Swap({ safe }: { safe: Address }) {
  const client = useClient();
  const eth = useBalance({ address: safe });
  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });

  const [amt, setAmt] = useState("");
  const [debounced, setDebounced] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(amt.trim()), 300);
    return () => clearTimeout(t);
  }, [amt]);

  const ethBal = eth.data?.value ?? 0n;
  const usdcBal = usdc.data ?? 0n;

  const amount = parseEth(debounced);
  const typed = amt.trim() !== "";
  const amountValid = amount !== null && amount > 0n;

  const q = useReadContract({
    address: QUOTER,
    abi: quoterAbi,
    functionName: "quoteExactInput",
    args: [PATH, amount ?? 0n],
    query: { enabled: amountValid, retry: false },
  });
  const rawQuote = q.data?.[0];
  const quote = typeof rawQuote === "bigint" && rawQuote > 0n ? rawQuote : null;

  // Never hand over more than 1% below the quoted amount: the swap reverts if it fills lower.
  const minOut = quote === null ? null : (quote * 99n) / 100n;

  let problem: string | null = null;
  if (typed && amount === null) problem = "Enter a number, up to 18 decimals.";
  else if (typed && amount !== null && amount === 0n) problem = "Enter an amount.";
  else if (amountValid && amount > ethBal) problem = "Not enough ETH.";
  else if (amountValid && eth.data?.decimals !== undefined && amount > ethBal - GAS_KEEP && amtIsMax(amt, ethBal))
    problem = "Not enough ETH left for gas.";
  else if (amountValid && q.isFetching) problem = "Getting a quote…";
  else if (amountValid && !quote) problem = q.error ? "No route for this amount." : "Getting a quote…";
  else if (!typed) problem = "Enter an amount of ETH.";

  async function go() {
    if (!amountValid || amount === null || minOut === null || quote === null) return;
    setBusy(true);
    setMsg(null);
    const params = {
      path: PATH,
      recipient: safe,
      deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
      amountIn: amount,
      amountOutMinimum: minOut,
    };
    try {
      await send([
        {
          to: ROUTER,
          value: amount,
          data: encodeFunctionData({ abi: routerAbi, functionName: "exactInput", args: [params] }),
        },
      ]);
      const out = await client.readContract({
        address: USDC,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [safe],
      });
      const got = out - usdcBal;
      setMsg({
        ok: true,
        text:
          got > 0n
            ? `Swapped ${ethString(amount)} ETH for ${formatUnits(got, 6)} USDC.`
            : `Swapped ${ethString(amount)} ETH for USDC.`,
      });
      setAmt("");
      setDebounced("");
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
      await Promise.all([eth.refetch(), usdc.refetch(), q.refetch()]);
    }
  }

  return (
    <div className="stack">
      <KVish eth={ethBal} usdc={usdcBal} ethLoading={eth.isLoading} usdcLoading={usdc.isLoading} />

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        pill="Max"
        onPill={() => setAmt(ethString(ethBal > GAS_KEEP ? ethBal - GAS_KEEP : 0n))}
        data-test="amount"
      />

      <p className="fine">
        You will get <b data-test="receive">{quote === null ? "—" : `${formatUnits(quote, 6)} USDC`}</b>
      </p>

      {typed && problem && <p className="err">{problem}</p>}

      <Go onClick={go} busy={busy} disabled={!!problem || busy} data-test="swap">
        Swap
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

function KVish({
  eth,
  usdc,
  ethLoading,
  usdcLoading,
}: {
  eth: bigint;
  usdc: bigint;
  ethLoading: boolean;
  usdcLoading: boolean;
}) {
  return (
    <p className="fine">
      You have{" "}
      <b data-test="eth-balance">
        {ethLoading ? "…" : `${formatUnits(eth, 18)} ETH`}
      </b>{" "}
      and{" "}
      <b data-test="usdc-balance">
        {usdcLoading ? "…" : `${formatUnits(usdc, 6)} USDC`}
      </b>
    </p>
  );
}

/* Max only fills the whole ETH balance, so gas can be checked against it. */
function amtIsMax(amt: string, ethBal: bigint): boolean {
  const a = parseEth(amt);
  if (a === null || ethBal <= GAS_KEEP) return false;
  return a > ethBal - GAS_KEEP;
}

// Keep maxUint256 referenced for the approval pattern used elsewhere in the kit.
void maxUint256;

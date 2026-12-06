import { useRef, useState } from "react";
import { encodeFunctionData, formatUnits, parseUnits, type Address, type Hex } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, KV, Net, Only, Progress, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

/* Ethereum mainnet. Re-check these before real funds move:
   wstETH, the Curve stETH pool and the Chainlink ETH/USD feed are all mainnet deployments. */
const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0";
const CURVE_STETH: Address = "0xDC24316b9AE028F1497c275EB9192a3Ea0f67022";
const ETH_USD: Address = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419";

const REF = 10n ** 18n; // 1 ETH in wei — every amount is handled in wei, never as a float
const MIN_STAKE = parseUnits("0.01", 18); // Lido takes at least 0.01 ETH
const GAS_KEEP = parseUnits("0.002", 18); // the Safe still needs a little ETH for the call
const SLIPPAGE = 990n; // 1%

const curveAbi = [
  {
    type: "function",
    name: "exchange_underlying",
    stateMutability: "payable",
    inputs: [
      { name: "_i", type: "int128" },
      { name: "_j", type: "int128" },
      { name: "_dx", type: "uint256" },
      { name: "_min_dx", type: "uint256" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "get_dy_underlying",
    stateMutability: "view",
    inputs: [
      { name: "_i", type: "int128" },
      { name: "_j", type: "int128" },
      { name: "_dx", type: "uint256" },
    ],
    outputs: [{ type: "uint256" }],
  },
] as const;

const wstEthAbi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "wrap", stateMutability: "nonpayable", inputs: [{ name: "_stETHAmount", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "getWstETHByStETH", stateMutability: "view", inputs: [{ name: "_stETHAmount", type: "uint256" }], outputs: [{ type: "uint256" }] },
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
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
] as const;

/* Curve's ABI uses int128 indices, which viem types more narrowly than the call needs.
   One cast here keeps the two Curve calls readable instead of littering the file. */
function encodeCall(abi: unknown, functionName: string, args: readonly unknown[]): Hex {
  return encodeFunctionData({ abi, functionName, args } as any) as Hex;
}

/** 18-decimals down to d places, trailing zeros dropped. Display only. */
function fmt(v: bigint, d: number): string {
  const [whole, frac = ""] = formatUnits(v, 18).split(".");
  const f = frac.slice(0, d).replace(/0+$/, "");
  return f ? `${whole}.${f}` : whole;
}

export default function App() {
  return (
    <Gate title="Lido stake">
      {({ address, chainId }) => (chainId === 1 ? <Stake safe={address} chainId={chainId} /> : <Only app="Lido stake" nets={[1]} />)}
    </Gate>
  );
}

type Quote = { rate?: bigint; ethUsd?: number; updatedAt?: number };

function Stake({ safe, chainId }: { safe: Address; chainId: number }) {
  const client = useClient();
  const t0 = useRef(Date.now());

  const eth = useBalance({ address: safe });
  const wst = useReadContract({ address: WSTETH, abi: wstEthAbi, functionName: "balanceOf", args: [safe] });

  const q = useQuery<Quote>({
    queryKey: ["lido-quote", chainId, safe],
    refetchInterval: 60_000,
    queryFn: async (): Promise<Quote> => {
      const out: Quote = {};
      // 1 ETH -> stETH on the Curve pool -> wstETH. Everything in wei, no floats.
      try {
        const stEthOut = (await client.readContract({
          address: CURVE_STETH,
          abi: curveAbi,
          functionName: "get_dy_underlying",
          args: [1, 0, REF],
        } as any)) as bigint;
        const wstOut = (await client.readContract({
          address: WSTETH,
          abi: wstEthAbi,
          functionName: "getWstETHByStETH",
          args: [stEthOut],
        })) as bigint;
        if (wstOut > 0n) out.rate = (REF * REF) / wstOut; // wei of ETH per 1 wstETH
      } catch {
        /* rate stays undefined, the page says so */
      }
      // Chainlink ETH/USD, for dollar context only
      try {
        const [round, dec] = (await Promise.all([
          client.readContract({ address: ETH_USD, abi: feedAbi, functionName: "latestRoundData" }) as any,
          client.readContract({ address: ETH_USD, abi: feedAbi, functionName: "decimals" }) as any,
        ])) as [[unknown, bigint, bigint, bigint, unknown], unknown];
        const d = Number(dec);
        if (round[1] !== undefined && (round[1] as bigint) > 0n && Number.isFinite(d)) {
          out.ethUsd = Number(formatUnits(round[1] as bigint, d));
          out.updatedAt = Number(round[3] as bigint);
        }
      } catch {
        /* no price, we just show no dollars */
      }
      return out;
    },
  });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const haveEth = eth.data?.value ?? 0n;
  const haveWst = (wst.data as bigint | undefined) ?? 0n;
  const rate = q.data?.rate;
  const ethUsd = q.data?.ethUsd;
  const stale = q.data?.updatedAt ? Date.now() / 1000 - q.data.updatedAt > 3600 : true;

  // typed string -> wei. parseUnits throws on anything that is not a plain decimal.
  let amount = 0n;
  let parseError: string | null = null;
  if (amt.trim() !== "") {
    try {
      amount = parseUnits(amt.trim(), 18);
    } catch {
      parseError = "That is not an ETH amount.";
    }
  }

  // what the typed amount is worth in wstETH, straight from the on-chain rate
  const receive = amount > 0n && rate && rate > 0n ? (amount * REF) / rate : 0n;
  const minReceive = receive > 0n ? (receive * SLIPPAGE) / 1000n : 0n;

  let problem: string | null = null;
  if (parseError) problem = parseError;
  else if (amt.trim() !== "" && amount < MIN_STAKE) problem = "Lido takes at least 0.01 ETH.";
  else if (amt.trim() !== "" && amount > haveEth) problem = "Not enough ETH in the wallet.";
  else if (amt.trim() !== "" && haveEth - amount < GAS_KEEP) problem = "Leave a little ETH for gas.";
  else if (amt.trim() !== "" && !rate) problem = "The rate has not loaded yet — press Refresh.";

  const usdOf = (v: bigint) => (ethUsd ? `≈ ${fmtUsdLocal((Number(formatUnits(v, 18)) || 0) * ethUsd)}` : "");

  async function stake() {
    setBusy(true);
    setMsg(null);
    try {
      // quote again right before signing so the wrap amount is the real delivery
      const stEthOut = (await client.readContract({
        address: CURVE_STETH,
        abi: curveAbi,
        functionName: "get_dy_underlying",
        args: [1, 0, amount],
      } as any)) as bigint;
      const minStEth = (stEthOut * SLIPPAGE) / 1000n;

      // ETH -> stETH (Curve) and stETH -> wstETH (Lido), one signature
      const calls: Call[] = [
        { to: CURVE_STETH, value: amount, data: encodeCall(curveAbi, "exchange_underlying", [1, 0, amount, minStEth]) },
        { to: WSTETH, data: encodeCall(wstEthAbi, "wrap", [stEthOut]) },
      ];
      await send(calls);

      setMsg({ ok: true, text: `Staked ${amt.trim()} ETH — about ${fmt(receive, 6)} wstETH.` });
      setAmt("");
      await Promise.all([eth.refetch(), wst.refetch(), q.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  function refresh() {
    setMsg(null);
    void eth.refetch();
    void wst.refetch();
    void q.refetch();
  }

  return (
    <div className="stack">
      <Net chainId={chainId} />

      <p className="fine">
        <b data-test="eth-balance">{formatUnits(haveEth, 18)} ETH</b>
        {ethUsd ? ` ${usdOf(haveEth)}` : ""}
      </p>
      <p className="fine">
        <b data-test="wsteth-balance">{formatUnits(haveWst, 18)} wstETH</b>
        {ethUsd && rate ? ` ${usdOf((haveWst * rate) / REF)}` : ""}
      </p>

      <p className="fine">
        1 wstETH is worth <b data-test="rate">{rate ? `${fmt(rate, 6)} ETH` : "—"}</b>
        {ethUsd && rate ? ` ${fmtUsdLocal((Number(formatUnits(rate, 18)) || 0) * ethUsd)}${stale ? " (stale price)" : ""}` : ""}
      </p>

      {q.isPending && <Progress startedAt={t0.current} ms={4000} label="Reading the wstETH rate" />}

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
        onPill={() => setAmt(fmt(haveEth > GAS_KEEP ? haveEth - GAS_KEEP : 0n, 18))}
        data-test="amount"
      />

      <p className="fine">
        You get <b data-test="receive">{receive > 0n ? `${fmt(receive, 6)} wstETH` : "0 wstETH"}</b>
      </p>

      <KV
        rows={[
          ["At least", receive > 0n ? `${fmt(minReceive, 6)} wstETH` : "—"],
          ["Minimum stake", "0.01 ETH"],
          ["Route", "ETH → stETH (Curve) → wstETH (Lido)"],
          ["One signature", "both steps are batched"],
        ]}
      />

      {problem && <p className="fine">{problem}</p>}

      <Go onClick={stake} busy={busy} disabled={!!problem} data-test="stake">
        Stake ETH
      </Go>

      <White onClick={refresh} data-test="refresh">
        Refresh
      </White>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

function fmtUsdLocal(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(2)}k`;
  return `$${n.toFixed(2)}`;
}

import { useState } from "react";
import { encodeFunctionData, formatUnits, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Net, Only, Result, White, fmtUsd } from "./ui";
import { errText, send, type Call } from "./tx";

/* Ethereum mainnet (chain 1).
   Re-check these three on mainnet before real funds move — a wrong address reads zero
   or moves funds elsewhere without anything failing to build:
     wstETH  Lido WrappedStETH
     CURVE   Curve's stETH/ETH pool, used to turn ETH into stETH
     FEED    Chainlink ETH / USD, for dollar context only                        */
const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0";
const CURVE: Address = "0xDC24316b9AE028F1497c275EB9192a3Ea0f67022";
const FEED: Address = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419";

const WAD = 10n ** 18n; // 1 ETH in wei — every amount stays a bigint, no floats
const MIN_STAKE = parseUnits("0.01", 18); // Lido rejects smaller stakes
const GAS_KEEP = parseUnits("0.001", 18); // leave the Safe something to pay gas with
const SLIPPAGE = 50n; // 0.5% of 1000

const wstEthAbi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
  { type: "function", name: "wrap", stateMutability: "nonpayable", inputs: [{ name: "_stETHAmount", type: "uint256" }], outputs: [{ name: "", type: "uint256" }] },
  { type: "function", name: "getWstETHByStETH", stateMutability: "view", inputs: [{ name: "_stETHAmount", type: "uint256" }], outputs: [{ name: "", type: "uint256" }] },
] as const;

const curveAbi = [
  {
    type: "function", name: "exchange_underlying", stateMutability: "payable",
    inputs: [{ name: "_i", type: "int128" }, { name: "_j", type: "int128" }, { name: "_dx", type: "uint256" }, { name: "_min_dx", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function", name: "get_dy_underlying", stateMutability: "view",
    inputs: [{ name: "_i", type: "int128" }, { name: "_j", type: "int128" }, { name: "_dx", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const feedAbi = [
  {
    type: "function", name: "latestRoundData", stateMutability: "view", inputs: [],
    outputs: [
      { name: "roundId", type: "uint80" }, { name: "answer", type: "int256" }, { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" }, { name: "answeredInRound", type: "uint80" },
    ],
  },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint8" }] },
] as const;

/** Chainlink answers can decode as a named object or a tuple; take either, safely. */
function field(d: unknown, name: string, index: number): bigint | undefined {
  if (!d) return undefined;
  if (Array.isArray(d)) return typeof d[index] === "bigint" ? (d[index] as bigint) : undefined;
  const v = (d as Record<string, unknown>)[name];
  return typeof v === "bigint" ? v : undefined;
}

export default function App() {
  return (
    <Gate title="Lido stake">
      {({ address, chainId }) => (chainId === 1 ? <Stake safe={address} /> : <Only app="Lido stake" nets={[1]} />)}
    </Gate>
  );
}

function Stake({ safe }: { safe: Address }) {
  const eth = useBalance({ address: safe });
  const wst = useReadContract({ address: WSTETH, abi: wstEthAbi, functionName: "balanceOf", args: [safe] });

  // 1 ETH -> stETH on Curve, then stETH -> wstETH. Both in wei, read through the wallet.
  const quote = useReadContract({ address: CURVE, abi: curveAbi, functionName: "get_dy_underlying", args: [0, 1, WAD], query: { retry: 1 } });
  const stEthForEth = quote.data ?? 0n;
  const conv = useReadContract({
    address: WSTETH,
    abi: wstEthAbi,
    functionName: "getWstETHByStETH",
    args: [stEthForEth],
    query: { enabled: stEthForEth > 0n, retry: 1 },
  });

  const round = useReadContract({ address: FEED, abi: feedAbi, functionName: "latestRoundData", query: { retry: 1 } });
  const feedDec = useReadContract({ address: FEED, abi: feedAbi, functionName: "decimals", query: { retry: 0 } });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const haveEth = eth.data?.value ?? 0n;
  const ethDec = eth.data?.decimals ?? 18;
  const haveWst = wst.data ?? 0n;

  // wstETH (18dp) you get for 1 ETH, and the ETH one whole wstETH is worth
  const wstForEth = conv.data ?? 0n;
  const rate = wstForEth > 0n ? (WAD * WAD) / wstForEth : undefined;

  const answer = field(round.data, "answer", 1);
  const updatedAt = field(round.data, "updatedAt", 3);
  const dec = Number(feedDec.data ?? 8);
  const ethUsd = answer !== undefined && answer > 0n ? Number(formatUnits(answer, Number.isFinite(dec) ? dec : 8)) : undefined;
  const stale = updatedAt === undefined ? ethUsd !== undefined : Date.now() / 1000 - Number(updatedAt) > 3600;

  const trimmed = amt.trim();
  let amount = 0n;
  let problem: string | null = null;
  if (trimmed !== "") {
    try {
      amount = parseUnits(trimmed, 18);
    } catch {
      problem = "Enter an amount like 0.5.";
    }
  }
  if (!problem && trimmed !== "") {
    if (amount < MIN_STAKE) problem = "Lido takes at least 0.01 ETH.";
    else if (amount > haveEth) problem = "The wallet holds less ETH than that.";
    else if (haveEth - amount < GAS_KEEP) problem = "Keep a little ETH for gas.";
  }

  // linear in the quote: the wstETH the typed amount delivers, in wei
  const receive = amount > 0n && wstForEth > 0n ? (amount * wstForEth) / WAD : 0n;

  const readFailed = !!quote.error || !!conv.error;

  async function stake() {
    setBusy(true);
    setMsg(null);
    try {
      // quote again at signing time, so the wrap amount is the real delivery
      const fresh = await quote.refetch();
      const stEth = fresh?.data ?? quote.data ?? 0n;
      if (stEth <= 0n) throw new Error("The pool quote is not available yet. Press Refresh, then stake again.");

      const minStEth = (stEth * (1000n - SLIPPAGE)) / 1000n;

      // ETH -> stETH and stETH -> wstETH in one signature
      const calls: Call[] = [
        { to: CURVE, value: amount, data: encodeFunctionData({ abi: curveAbi, functionName: "exchange_underlying", args: [0, 1, amount, minStEth] }) },
        { to: WSTETH, data: encodeFunctionData({ abi: wstEthAbi, functionName: "wrap", args: [stEth] }) },
      ];
      await send(calls);

      setMsg({ ok: true, text: `Staked ${trimmed} ETH for about ${formatUnits(receive, 6)} wstETH.` });
      setAmt("");
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
      // refresh everything on the page; never let a refetch hide the outcome above
      await Promise.allSettled([eth.refetch(), wst.refetch(), quote.refetch(), conv.refetch(), round.refetch(), feedDec.refetch()]);
    }
  }

  function refresh() {
    setMsg(null);
    void Promise.allSettled([eth.refetch(), wst.refetch(), quote.refetch(), conv.refetch(), round.refetch(), feedDec.refetch()]);
  }

  return (
    <div className="stack">
      <Net chainId={1} />

      <p className="fine">
        <b data-test="eth-balance">{formatUnits(haveEth, ethDec)} ETH</b>
        {ethUsd !== undefined ? ` ${fmtUsd(Number(formatUnits(haveEth, ethDec)) * ethUsd)}` : ""}
      </p>
      <p className="fine">
        <b data-test="wsteth-balance">{formatUnits(haveWst, 18)} wstETH</b>
        {ethUsd !== undefined && rate !== undefined ? ` ${fmtUsd((Number(formatUnits(haveWst, 18)) * Number(formatUnits(rate, 18))) * ethUsd)}` : ""}
      </p>

      <p className="fine">
        1 wstETH is worth <b data-test="rate">{rate !== undefined ? `${formatUnits(rate, 18)} ETH` : "—"}</b>
        {ethUsd !== undefined ? (stale ? " (stale price)" : "") : " (price unavailable)"}
      </p>

      {readFailed && (
        <p className="fine">
          The wstETH rate could not be read. <White onClick={refresh} data-test="retry">Try again</White>
        </p>
      )}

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
        onPill={() => setAmt(haveEth > GAS_KEEP ? formatUnits(haveEth - GAS_KEEP, ethDec) : "")}
        data-test="amount"
      />

      <p className="fine">
        You get <b data-test="receive">{formatUnits(receive, 18)} wstETH</b>
      </p>

      <KV
        rows={[
          ["Rate", rate !== undefined ? `${formatUnits(rate, 18)} ETH per wstETH` : "—"],
          ["Slippage", "0.5%"],
          ["Minimum", "0.01 ETH"],
          ["Steps", "ETH → stETH → wstETH, one signature"],
        ]}
      />

      {problem && <p className="fine">{problem}</p>}

      <Go onClick={stake} busy={busy} disabled={!!problem || trimmed === ""} data-test="stake">
        Stake ETH
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

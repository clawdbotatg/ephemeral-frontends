import { useState } from "react";
import { encodeFunctionData, formatUnits, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Net, Only, Result, White, fmtUsd } from "./ui";
import { errText, send, type Call } from "./tx";

/* Ethereum mainnet (chain 1).
   Re-check all three addresses on mainnet before real funds move: a stale one reads zero
   or moves funds elsewhere, and none of that fails to build. */
const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // Lido WrappedStETH
const CURVE: Address = "0xDC24316b9AE028F1497c275EB9192a3Ea0f67022"; // Curve stETH/ETH pool
const FEED: Address = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"; // Chainlink ETH/USD

const ETH_SENTINEL = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"; // how Curve names native ETH
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";

const WAD = 10n ** 18n; // 1 ETH in wei — amounts stay bigint, never a float
const MIN_STAKE = parseUnits("0.01", 18); // Lido rejects anything smaller
const GAS_KEEP = parseUnits("0.001", 18); // the Safe needs ETH left over for gas
const SLIP = 50n; // 0.5% slippage, out of 1000

const wstEthAbi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
  { type: "function", name: "wrap", stateMutability: "nonpayable", inputs: [{ name: "_stETHAmount", type: "uint256" }], outputs: [{ name: "", type: "uint256" }] },
  { type: "function", name: "getWstETHByStETH", stateMutability: "view", inputs: [{ name: "_stETHAmount", type: "uint256" }], outputs: [{ name: "", type: "uint256" }] },
] as const;

const curveAbi = [
  { type: "function", name: "coins", stateMutability: "view", inputs: [{ name: "", type: "uint256" }], outputs: [{ name: "", type: "address" }] },
  {
    type: "function", name: "exchange_underlying", stateMutability: "payable",
    inputs: [
      { name: "_i", type: "int128" }, { name: "_j", type: "int128" },
      { name: "_dx", type: "uint256" }, { name: "_min_dx", type: "uint256" },
    ],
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

/** Chainlink results can decode as a tuple or a named object; read either, safely. */
function field(d: unknown, name: string, index: number): bigint | undefined {
  if (!d) return undefined;
  if (Array.isArray(d)) return typeof d[index] === "bigint" ? (d[index] as bigint) : undefined;
  const v = (d as Record<string, unknown>)[name];
  return typeof v === "bigint" ? v : undefined;
}

/** Which Curve slot holds ETH, so the swap runs in the right direction. */
function direction(a: unknown, b: unknown): [bigint, bigint] | null {
  const isEth = (x: unknown) => {
    const s = typeof x === "string" ? x.toLowerCase() : "";
    return s === ETH_SENTINEL || s === WETH.toLowerCase();
  };
  if (isEth(a) && !isEth(b)) return [0n, 1n]; // ETH in slot 0 → stETH in slot 1
  if (!isEth(a) && isEth(b)) return [1n, 0n]; // ETH in slot 1 → stETH in slot 0
  return null;
}

export default function App() {
  return (
    <Gate title="Lido stake">
      {({ address, chainId }) => (chainId === 1 ? <Stake safe={address} chainId={chainId} /> : <Only app="Lido stake" nets={[1]} />)}
    </Gate>
  );
}

function Stake({ safe, chainId }: { safe: Address; chainId: number }) {
  const eth = useBalance({ address: safe });
  const wst = useReadContract({ address: WSTETH, abi: wstEthAbi, functionName: "balanceOf", args: [safe], query: { retry: 1 } });

  const coinA = useReadContract({ address: CURVE, abi: curveAbi, functionName: "coins", args: [0], query: { retry: 1 } });
  const coinB = useReadContract({ address: CURVE, abi: curveAbi, functionName: "coins", args: [1], query: { retry: 1 } });
  // This pool holds stETH at 0 and ETH at 1, so ETH → stETH is (1, 0). The pool itself
  // answers when it can; the constant is only a fallback if `coins` does not.
  const dir = direction(coinA.data, coinB.data) ?? [1n, 0n];

  // 1 ETH → stETH on Curve, all in wei
  const quote = useReadContract({
    address: CURVE, abi: curveAbi, functionName: "get_dy_underlying",
    args: [dir[0], dir[1], WAD], query: { retry: 1 },
  });
  const stEthForEth = quote.data ?? 0n;

  // stETH → wstETH, so the quote is in the token the wallet actually receives
  const conv = useReadContract({
    address: WSTETH, abi: wstEthAbi, functionName: "getWstETHByStETH", args: [stEthForEth],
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

  const wstForEth = conv.data ?? 0n; // wstETH (18dp) for 1 ETH
  const rate = wstForEth > 0n ? (WAD * WAD) / wstForEth : undefined; // wei of ETH per 1 wstETH

  const answer = field(round.data, "answer", 1);
  const updatedAt = field(round.data, "updatedAt", 3);
  const dec = Number(feedDec.data ?? 8);
  const ethUsd = answer !== undefined && answer > 0n ? Number(formatUnits(answer, Number.isFinite(dec) ? dec : 8)) : undefined;
  const stale = updatedAt === undefined ? ethUsd !== undefined : Date.now() / 1000 - Number(updatedAt) > 3600;
  const usd = (tokens: bigint) =>
    ethUsd !== undefined && Number.isFinite(Number(formatUnits(tokens, 18))) ? fmtUsd(Number(formatUnits(tokens, 18)) * ethUsd) : undefined;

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
  }

  const receive = amount > 0n && wstForEth > 0n ? (amount * wstForEth) / WAD : 0n;
  const noQuote = !!quote.error || !!conv.error || (amount > 0n && wstForEth === 0n);
  const gasNote = amount > 0n && haveEth - amount < GAS_KEEP ? "Leave a little ETH behind for gas." : null;

  const refreshAll = () =>
    Promise.allSettled([eth.refetch(), wst.refetch(), coinA.refetch(), coinB.refetch(), quote.refetch(), conv.refetch(), round.refetch(), feedDec.refetch()]);

  async function stake() {
    setBusy(true);
    setMsg(null);
    try {
      // quote again at signing time, so the wrap amount is the real delivery
      const fresh = await quote.refetch();
      const stEth = fresh?.data ?? quote.data ?? 0n;
      if (stEth <= 0n) {
        setMsg({ ok: false, text: "The stETH quote is not available yet. Press Retry, then stake again." });
        return;
      }
      const minStEth = (stEth * (1000n - SLIP)) / 1000n;

      // ETH → stETH (Curve) and stETH → wstETH (Lido), one signature
      const calls: Call[] = [
        { to: CURVE, value: amount, data: encodeFunctionData({ abi: curveAbi, functionName: "exchange_underlying", args: [dir[0], dir[1], amount, minStEth] }) },
        { to: WSTETH, data: encodeFunctionData({ abi: wstEthAbi, functionName: "wrap", args: [stEth] }) },
      ];
      await send(calls);

      setMsg({ ok: true, text: `Staked ${trimmed} ETH — about ${formatUnits(receive, 18)} wstETH.` });
      setAmt("");
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
      await refreshAll(); // every number on the page, whatever happened
    }
  }

  return (
    <div className="stack">
      <Net chainId={chainId} />

      <p className="fine">
        <b data-test="eth-balance">{formatUnits(haveEth, ethDec)} ETH</b>
        {usd(haveEth) ? ` ${usd(haveEth)}` : ""}
      </p>
      <p className="fine">
        <b data-test="wsteth-balance">{formatUnits(haveWst, 18)} wstETH</b>
        {rate !== undefined && usd((haveWst * rate) / WAD) ? ` ${usd((haveWst * rate) / WAD)}` : ""}
      </p>

      <p className="fine">
        1 wstETH is worth <b data-test="rate">{rate !== undefined ? `${formatUnits(rate, 18)} ETH` : "—"}</b>
        {rate !== undefined ? (ethUsd === undefined ? " (price unavailable)" : stale ? " (stale price)" : ` ${usd(rate)}`) : ""}
      </p>

      {noQuote && (
        <p className="fine">
          The wstETH rate could not be read. <White onClick={() => void refreshAll()} data-test="retry">Retry</White>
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
          ["At least", receive > 0n ? `${formatUnits((receive * (1000n - SLIP)) / 1000n, 18)} wstETH (0.5% slippage)` : "—"],
          ["Minimum stake", "0.01 ETH"],
          ["Route", "ETH → stETH → wstETH, one signature"],
        ]}
      />

      {problem && <p className="fine">{problem}</p>}
      {!problem && gasNote && <p className="fine">{gasNote}</p>}

      <Go onClick={stake} busy={busy} disabled={!!problem || trimmed === ""} data-test="stake">
        Stake ETH
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

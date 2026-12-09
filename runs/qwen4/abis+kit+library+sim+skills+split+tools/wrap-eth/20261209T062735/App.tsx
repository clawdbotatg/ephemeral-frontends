import { useState } from "react";
import { encodeFunctionData, formatUnits, parseEther, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result, KV } from "./ui";
import { errText, send, type Call } from "./tx";

const WETH: Address = "0x4200000000000000000000000000000000000006"; // Base WETH, 18 decimals
const ETH_FEED: Address = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70"; // Chainlink ETH/USD on Base, 8 decimals

const wethAbi = [
  { type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] } as const,
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "wad", type: "uint256" }], outputs: [] } as const,
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ name: "", type: "uint256" }] } as const,
] as const;

const feedAbi = [
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint8" }] } as const,
  {
    type: "function",
    name: "latestRoundData",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedBy", type: "address" },
      { name: "answeredInRound", type: "uint80" },
    ],
  } as const,
] as const;

export default function App() {
  return (
    <Gate title="Wrap ETH">
      {({ address, chainId }) =>
        chainId === 8453 ? <Wrap safe={address} /> : <Only app="Wrap ETH" nets={[8453]} />
      }
    </Gate>
  );
}

/** Strict decimal parse: whole coins in, wei out. No floats, ever. */
function parseAmount(s: string): bigint | null {
  const t = s.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  try {
    return parseEther(t);
  } catch {
    return null;
  }
}

function Wrap({ safe }: { safe: Address }) {
  const eth = useBalance({ address: safe });
  const weth = useReadContract({ address: WETH, abi: wethAbi, functionName: "balanceOf", args: [safe] });
  const dec = useReadContract({ address: ETH_FEED, abi: feedAbi, functionName: "decimals" });
  const feed = useReadContract({ address: ETH_FEED, abi: feedAbi, functionName: "latestRoundData" });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState<"eth" | "weth" | null>(null);
  const [busy, setBusy] = useState<"wrap" | "unwrap" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const ethBal = eth.data?.value ?? 0n;
  const wethBal = weth.data ?? 0n;

  const amount = parseAmount(amt);
  const badInput = amt.trim() !== "" && amount === null;

  // Chainlink ETH/USD on Base has 8 decimals (read, not guessed).
  const usd = (() => {
    const r = feed.data;
    const d = dec.data;
    if (!r || d === undefined) return null;
    const answer = r[1];
    if (answer <= 0n) return null;
    const ethUsd = Number(formatUnits(answer, d));
    if (!Number.isFinite(ethUsd)) return null;
    const have = Number(formatUnits(ethBal + wethBal, 18)) * ethUsd;
    return `$${have.toFixed(2)}`;
  })();

  function refresh() {
    void eth.refetch();
    void weth.refetch();
    void dec.refetch();
    void feed.refetch();
  }

  let problem: string | null = null;
  if (badInput) problem = "Enter a number, like 0.5.";
  else if (amount === null) problem = "Enter an amount.";
  else if (amount === 0n) problem = "Amount must be more than 0.";

  async function act(kind: "wrap" | "unwrap") {
    if (amount === null) return;
    if (kind === "wrap" && amount > ethBal) {
      setMsg({ ok: false, text: "Not enough ETH." });
      return;
    }
    if (kind === "unwrap" && amount > wethBal) {
      setMsg({ ok: false, text: "Not enough WETH." });
      return;
    }
    setBusy(kind);
    setMsg(null);
    try {
      const calls: Call[] =
        kind === "wrap"
          ? [{ to: WETH, data: "0x" as const, value: amount }]
          : [{ to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [amount] }) }];
      await send(calls);
      const shown = all === null ? amt.trim() : formatUnits(kind === "wrap" ? ethBal : wethBal, 18);
      setMsg({ ok: true, text: `${kind === "wrap" ? "Wrapped" : "Unwrapped"} ${shown} ETH.` });
      setAmt("");
      setAll(null);
      refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  const wrapDisabled = problem !== null || (!badInput && (amount === null || amount > ethBal));
  const unwrapDisabled = problem !== null || (!badInput && (amount === null || amount > wethBal));

  return (
    <div className="stack">
      <h2>Wrap ETH on Base</h2>

      <KV
        rows={[
          ["ETH balance", `${formatUnits(ethBal, 18)} ETH`],
          ["WETH balance", `${formatUnits(wethBal, 18)} WETH`],
          ["Total value", usd ?? "price unavailable"],
        ]}
      />

      <p className="fine">
        You have <b data-test="eth-balance">{formatUnits(ethBal, 18)} ETH</b>
      </p>
      <p className="fine">
        Wrapped: <b data-test="weth-balance">{formatUnits(wethBal, 18)} WETH</b>
      </p>

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => {
          setAmt(e.target.value);
          setAll(null);
        }}
        pill="Max"
        onPill={() => {
          // WETH only exists once you have wrapped; ETH is what you wrap with.
          if (wethBal > 0n) {
            setAmt(formatUnits(wethBal, 18));
            setAll("weth");
          } else {
            setAmt(formatUnits(ethBal, 18));
            setAll("eth");
          }
        }}
        data-test="amount"
      />

      <Go onClick={() => act("wrap")} busy={busy === "wrap"} disabled={wrapDisabled} data-test="wrap">
        Wrap
      </Go>

      <Go onClick={() => act("unwrap")} busy={busy === "unwrap"} disabled={unwrapDisabled} data-test="unwrap">
        Unwrap
      </Go>

      {problem && <p className="fine">{problem}</p>}

      <p className="fine">Wrapping and unwrapping need no approval — one call each, 1:1 at 18 decimals.</p>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

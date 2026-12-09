import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Net, Only, Result } from "./ui";
import { errText, send } from "./tx";

// WETH9 on Base — verified: name WETH9, decimals 18, deposit() payable, withdraw(uint256)
const WETH: Address = "0x4200000000000000000000000000000000000006";
// Chainlink ETH / USD on Base, for fiat context only
const FEED: Address = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70";

const wethAbi = [
  { type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "wad", type: "uint256" }], outputs: [] },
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
      { name: "answeredInRound", type: "uint256" },
    ],
  },
] as const;

const decimalsAbi = [{ type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint8" }] }] as const;

/** "1.5" -> 1500000000000000000n. String math only, no floats. null if it can't go on chain. */
function parseWei(input: string): bigint | null {
  const t = input.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  if (frac.length > 18) return null;
  const w = BigInt(whole) * 10n ** 18n;
  return whole === "0" && frac.replace(/0+$/, "") === "" ? 0n : w + BigInt(frac.padEnd(18, "0") || "0");
}

function show(wei: bigint | undefined) {
  if (wei === undefined) return "…";
  return `${Number(formatUnits(wei, 18)).toFixed(4)} ETH`;
}

export default function App() {
  return (
    <Gate title="Wrap ETH">
      {({ address, chainId }) =>
        chainId === 8453 ? <Main safe={address} chainId={chainId} /> : <Only app="Wrap ETH" nets={[8453]} />
      }
    </Gate>
  );
}

function Main({ safe, chainId }: { safe: Address; chainId: number }) {
  const eth = useBalance({ address: safe });
  const weth = useReadContract({ address: WETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });

  const round = useReadContract({ address: FEED, abi: feedAbi, functionName: "latestRoundData" });
  const feedDec = useReadContract({ address: FEED, abi: decimalsAbi, functionName: "decimals" });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState<"wrap" | "unwrap" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const ethWei = eth.data?.value ?? 0n;
  const wethWei = weth.data ?? 0n;

  const amountWei = parseWei(amt);
  const badNumber = amt.trim() !== "" && amountWei === null;
  const problem =
    amt.trim() === ""
      ? "Enter an amount."
      : badNumber
        ? "Enter a number with at most 18 decimals."
        : amountWei === 0n
          ? "Enter an amount above zero."
          : null;

  const wrapProblem = problem ?? (amountWei !== null && amountWei > ethWei ? `Not enough ETH (you have ${show(ethWei)}).` : null);
  const unwrapProblem = problem ?? (amountWei !== null && amountWei > wethWei ? `Not enough WETH (you have ${show(wethWei)}).` : null);

  // fiat context, from the Chainlink feed; label it if stale or unavailable
  let usd = "";
  const answer = round.data?.[1];
  const fdec = feedDec.data;
  const updatedAt = round.data?.[3];
  if (answer !== undefined && fdec !== undefined && answer > 0n) {
    const price = Number(formatUnits(answer < 0n ? -answer : answer, fdec));
    const value = Number(formatUnits(ethWei + wethWei, 18)) * price;
    const ageSec = updatedAt !== undefined ? Date.now() / 1000 - Number(updatedAt) : Infinity;
    const stale = !Number.isFinite(ageSec) || ageSec > 3600;
    usd = `$${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${stale ? " (stale price)" : ""}`;
  }

  function refetchAll() {
    void eth.refetch();
    void weth.refetch();
  }

  async function act(kind: "wrap" | "unwrap") {
    const p = kind === "wrap" ? wrapProblem : unwrapProblem;
    if (p || amountWei === null) return;
    setBusy(kind);
    setMsg(null);
    try {
      const call =
        kind === "wrap"
          ? { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: amountWei }
          : { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [amountWei] }) };
      await send([call]);
      setMsg({
        ok: true,
        text: kind === "wrap" ? `Wrapped ${amt} ETH into WETH.` : `Unwrapped ${amt} WETH into ETH.`,
      });
      setAmt("");
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
      refetchAll();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        <Net chainId={chainId} /> · wallet {safe.slice(0, 6)}…{safe.slice(-4)}
      </p>

      <h2>Balances</h2>
      <p className="big">
        <b data-test="eth-balance">{show(eth.data?.value)}</b>
      </p>
      <p className="fine">
        <b data-test="weth-balance">{show(weth.data)}</b>
      </p>
      <p className="fine">{usd ? `ETH + WETH ≈ ${usd}` : "Price unavailable."}</p>

      <h2>Wrap / Unwrap</h2>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        pill="Max"
        onPill={() => setAmt(formatUnits(ethWei, 18))}
        data-test="amount"
      />
      {wrapProblem && <p className="fine">{wrapProblem}</p>}

      <Go onClick={() => act("wrap")} busy={busy === "wrap"} disabled={busy !== null || !!wrapProblem} data-test="wrap">
        Wrap ETH → WETH
      </Go>
      <Go onClick={() => act("unwrap")} busy={busy === "unwrap"} disabled={busy !== null || !!unwrapProblem} data-test="unwrap">
        Unwrap WETH → ETH
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

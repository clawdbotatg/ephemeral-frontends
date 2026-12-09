import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { erc20Abi, formatUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Net, Only, Result, White } from "./ui";
import { errText, send, useClient } from "./tx";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // Lido wstETH, Ethereum, 18 dp
const ETHUSD: Address = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"; // Chainlink ETH/USD, Ethereum

export default function App() {
  return (
    <Gate title="Lido stake">
      {({ address, chainId }) =>
        chainId === 1 ? <Stake safe={address} chainId={chainId} /> : <Only app="Lido stake" nets={[1]} />
      }
    </Gate>
  );
}

/** Whole-coin string → wei, pure string math in bigint. Never floats. */
function parseEth(s: string): bigint | null {
  const t = s.trim();
  if (t === "" || !/^\d*(\.\d*)?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  if (frac.length > 18) return null;
  return BigInt((whole === "" ? "0" : whole) + frac.padEnd(18, "0"));
}

function dec(v: bigint, dp = 6): string {
  const [whole, frac] = formatUnits(v, 18).split(".");
  const cut = frac ? frac.slice(0, dp).replace(/0+$/, "") : "";
  return cut ? `${whole}.${cut}` : whole;
}

const quoteAbi = [
  {
    inputs: [{ name: "stETHAmount", type: "uint256" }],
    name: "getWstETHByStETH",
    outputs: [{ type: "uint256" }],
    stateMutability: "view",
    type: "function",
  },
] as const;

const priceAbi = [
  { inputs: [], name: "decimals", outputs: [{ type: "uint8" }], stateMutability: "view", type: "function" },
  {
    inputs: [],
    name: "latestRoundData",
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
    stateMutability: "view",
    type: "function",
  },
] as const;

function Stake({ safe, chainId }: { safe: Address; chainId: number }) {
  const client = useClient();

  const wst = useReadContract({ address: WSTETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const rate = useReadContract({
    address: WSTETH,
    abi: [{ inputs: [], name: "stEthPerToken", outputs: [{ type: "uint256" }], stateMutability: "view", type: "function" }],
    functionName: "stEthPerToken",
  });
  const eth = useBalance({ address: safe });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = wst.data ?? 0n;
  const ethHave = eth.data?.value ?? 0n;
  const perToken = (rate.data as bigint | undefined) ?? 0n;

  const parsed = useMemo(() => parseEth(amt), [amt]);
  const badSyntax = amt.trim() !== "" && parsed === null;
  const amount = all && ethHave > 0n ? ethHave : parsed ?? 0n;

  const preview = useQuery({
    queryKey: ["preview", WSTETH, amount.toString()],
    queryFn: () =>
      client.readContract({ address: WSTETH, abi: quoteAbi, functionName: "getWstETHByStETH", args: [amount] }),
    enabled: amount > 0n,
  });
  const getting = (preview.data as bigint | undefined) ?? 0n;

  const price = useQuery({
    queryKey: ["ethusd", ETHUSD],
    queryFn: async () => {
      const [d, round] = await Promise.all([
        client.readContract({ address: ETHUSD, abi: priceAbi, functionName: "decimals" }),
        client.readContract({ address: ETHUSD, abi: priceAbi, functionName: "latestRoundData" }),
      ]);
      const answer = round[1];
      const a = answer < 0n ? -answer : answer;
      return Number(formatUnits(a, d));
    },
    staleTime: 60_000,
  });

  const usd = (tokenWei: bigint) => {
    if (price.data === undefined) return "price unavailable";
    const dollars = Number(formatUnits(tokenWei, 18)) * price.data;
    return `≈ $${dollars.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  };

  const problem = badSyntax
    ? "Enter a valid ETH amount (up to 18 decimals)."
    : amount <= 0n
      ? "Enter an amount."
      : amount > ethHave
        ? "Not enough ETH."
        : ethHave - amount < 10n ** 15n && !all
          ? "Leave a little ETH for gas."
          : parsed !== null && getting <= 0n
            ? "That amount would mint no wstETH."
            : null;

  async function stake() {
    setBusy(true);
    setMsg(null);
    try {
      // Plain ETH transfer to the wstETH contract stakes with Lido and mints wstETH in one call.
      await send([{ to: WSTETH, data: "0x", value: amount }]);
      setMsg({ ok: true, text: `Staked ${dec(amount)} ETH — about ${dec(getting)} wstETH minted.` });
      setAmt("");
      setAll(false);
      await Promise.all([eth.refetch(), wst.refetch(), rate.refetch(), preview.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        <Net chainId={chainId} /> Stake ETH with Lido. Your ETH goes into Lido and you receive wstETH.
      </p>

      <KV
        rows={[
          ["ETH balance", `${dec(ethHave)} ETH`],
          ["wstETH balance", `${dec(have)} wstETH`],
          ["1 wstETH is worth", `${Number(formatUnits(perToken, 18)).toFixed(4)} ETH`],
          ["Your ETH", usd(ethHave)],
          ["Your wstETH", usd(have)],
        ]}
      />

      <p className="fine">
        ETH balance: <b data-test="eth-balance">{dec(ethHave)} ETH</b>
      </p>
      <p className="fine">
        wstETH balance: <b data-test="wsteth-balance">{dec(have)} wstETH</b>
      </p>
      <p className="fine">
        Rate: <b data-test="rate">{Number(formatUnits(perToken, 18)).toFixed(4)} ETH per wstETH</b>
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
        pillOff={ethHave <= 0n}
        onPill={() => {
          setAmt(formatUnits(ethHave, 18));
          setAll(true);
        }}
        data-test="amount"
      />

      <p className="fine">
        You will receive <b data-test="receive">{dec(getting)} wstETH</b> ({usd(getting)})
      </p>

      <Go onClick={stake} busy={busy} disabled={!!problem} data-test="stake">
        Stake
      </Go>

      <White
        onClick={() => {
          setAmt("");
          setAll(false);
          setMsg(null);
        }}
        data-test="clear"
      >
        Clear
      </White>

      {(amt !== "" || problem) && problem && <p className="err">{problem}</p>}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

import { useState } from "react";
import { formatEther, formatUnits, getAddress, isAddress, parseEther, type Address, type Hex } from "viem";
import { useBalance, useReadContracts } from "wagmi";
import { Box, Gate, Go, KV, Net, Result, Rows, Row } from "./ui";
import { errText, send, type Call } from "./tx";

const LINK_ETH_USD: Record<number, Address> = {
  1: "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419",
  8453: "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70",
};

const linkAbi = [
  {
    inputs: [],
    name: "decimals",
    outputs: [{ internalType: "uint8", name: "", type: "uint8" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [],
    name: "latestRoundData",
    outputs: [
      { internalType: "uint80", name: "roundId", type: "uint80" },
      { internalType: "int256", name: "answer", type: "int256" },
      { internalType: "uint256", name: "startedAt", type: "uint256" },
      { internalType: "uint256", name: "updatedAt", type: "uint256" },
      { internalType: "uint80", name: "answeredInRound", type: "uint80" },
    ],
    stateMutability: "view",
    type: "function",
  },
] as const;

export default function App() {
  return (
    <Gate title="Send ETH">
      {({ address, chainId }) => <Main safe={address} chainId={chainId} />}
    </Gate>
  );
}

const AMOUNT_RE = /^(\d+(\.\d{0,18})?|\.\d{1,18})$/;

function Main({ safe, chainId }: { safe: Address; chainId: number }) {
  const bal = useBalance({ address: safe });
  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = bal.data?.value ?? 0n;

  // Chainlink ETH/USD, best effort. Only for chains that have a feed here.
  const feed = LINK_ETH_USD[chainId];
  const price = useReadContracts({
    contracts: feed
      ? [
          { address: feed, abi: linkAbi, functionName: "decimals" },
          { address: feed, abi: linkAbi, functionName: "latestRoundData" },
        ]
      : [],
    query: { enabled: !!feed },
  });

  let usdPerEth: number | null = null;
  const round = feed ? (price.data as readonly [{ status: string; result?: unknown }, { status: string; result?: unknown }] | undefined) : undefined;
  const decRes = round?.[0];
  const roundRes = round?.[1];
  if (feed && decRes?.status === "success" && roundRes?.status === "success" && typeof decRes.result === "number") {
    const data = roundRes.result as readonly [bigint, bigint, bigint, bigint, bigint];
    const answer = data[1];
    usdPerEth = Number(formatUnits(answer < 0n ? 0n : answer, decRes.result));
  }
  const ethNum = Number(formatEther(have));
  const haveUsd = usdPerEth === null ? null : ethNum * usdPerEth;

  let amountWei = 0n;
  let parseError: string | null = null;
  const trimmed = amt.trim();
  if (trimmed.length > 0) {
    if (!AMOUNT_RE.test(trimmed)) {
      parseError = "Use plain numbers only, e.g. 1.5 (max 18 decimals).";
    } else {
      try {
        amountWei = parseEther(trimmed);
      } catch {
        parseError = "That is not a number.";
      }
    }
  }

  const toTrimmed = to.trim();
  const toOk = toTrimmed.length === 0 ? false : isAddress(toTrimmed);
  const toChecksum = toOk ? getAddress(toTrimmed) : null;

  const problem = !toOk
    ? toTrimmed.length === 0
      ? null
      : "Enter a valid 0x… address."
    : amountWei === 0n
      ? parseError ?? "Enter an amount."
      : parseError
        ? parseError
        : amountWei >= have
          ? `Not enough ETH. You have ${formatEther(have)} ETH and the wallet also needs gas.`
          : bal.isLoading || bal.isError
            ? "Waiting for your balance…"
            : null;

  const shownProblem = problem && (toTrimmed.length > 0 || trimmed.length > 0 || bal.isError) ? problem : null;

  async function pay() {
    if (!toChecksum || amountWei <= 0n) return;
    setBusy(true);
    setMsg(null);
    try {
      const calls: Call[] = [{ to: toChecksum, data: "0x" as Hex, value: amountWei }];
      await send(calls);
      setMsg({ ok: true, text: `Sent ${trimmed} ETH to ${toChecksum}.` });
      setAmt("");
      await Promise.all([bal.refetch(), price.refetch()]);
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
        <b data-test="balance">{formatEther(have)} ETH</b>
        {haveUsd !== null ? ` (≈ $${haveUsd.toFixed(2)})` : " (price unavailable on this network)"}
      </p>

      <Box
        placeholder="0x… recipient"
        value={to}
        onChange={e => setTo(e.target.value)}
        data-test="to"
      />

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        pill="Max"
        onPill={() => {
          // Keep a little back for gas: 1% of the balance.
          setAmt(formatEther(have - have / 100n));
        }}
        data-test="amount"
      />

      {shownProblem && <p className="err">{shownProblem}</p>}

      <Rows>
        <Row title="Recipient" right={toChecksum ?? "— not an address yet"} data-test="recipient-row" />
        <Row
          title="Amount"
          right={amountWei > 0n ? `${trimmed} ETH` : "0 ETH"}
          rightSub={usdPerEth !== null && amountWei > 0n ? `≈ $${(Number(formatEther(amountWei)) * usdPerEth).toFixed(2)}` : undefined}
          data-test="amount-row"
        />
      </Rows>

      <KV
        rows={[
          ["Wallet", safe],
          ["Network", chainId === 1 ? "Ethereum" : chainId === 8453 ? "Base" : `chain ${chainId}`],
        ]}
      />

      <Go onClick={pay} busy={busy} disabled={!!problem} data-test="send">
        Send
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

import { useState } from "react";
import { formatEther, formatUnits, isAddress, parseAbi, parseUnits, type Address } from "viem";
import { useBalance } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, Net, Result, fmtUsd } from "./ui";
import { errText, send, useClient } from "./tx";

// Base ETH/USD Chainlink feed (checked on chain). Only used on Base.
const FEED: Address = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70";
const feedAbi = parseAbi([
  "function decimals() view returns (uint8)",
  "function latestAnswer() view returns (int256)",
  "function latestTimestamp() view returns (uint256)",
]);

export default function App() {
  return (
    <Gate title="Send ETH">
      {({ address, chainId }) => (
        <Main safe={address} chainId={chainId} />
      )}
    </Gate>
  );
}

function Main({ safe, chainId }: { safe: Address; chainId: number }) {
  const bal = useBalance({ address: safe });
  const client = useClient();

  const price = useQuery({
    queryKey: ["eth-usd", chainId],
    queryFn: async () => {
      if (chainId !== 8453) return null; // no checked feed on other chains
      const [dec, answer, ts] = await Promise.all([
        client.readContract({ address: FEED, abi: feedAbi, functionName: "decimals" }),
        client.readContract({ address: FEED, abi: feedAbi, functionName: "latestAnswer" }),
        client.readContract({ address: FEED, abi: feedAbi, functionName: "latestTimestamp" }),
      ]);
      if (answer <= 0n) return null;
      return { usd: Number(formatUnits(answer, dec)), at: Number(ts) * 1000 };
    },
    staleTime: 60_000,
  });

  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = bal.data?.value ?? 0n;

  let amount = 0n;
  try {
    if (/^\d+(\.\d{1,18})?$/.test(amt)) amount = parseUnits(amt, 18); // string only, no floats
  } catch {}

  const problem =
    !isAddress(to)
      ? "Enter a valid address."
      : to === safe
        ? "That is your own wallet."
        : !/^\d+(\.\d{1,18})?$/.test(amt)
          ? "Enter an amount (up to 18 decimals)."
          : amount <= 0n
            ? "Enter an amount."
            : amount > have
              ? "Not enough ETH."
              : null;

  const priceUsd = price.data ? price.data.usd : null;
  const stale = priceUsd !== null && price.data && Date.now() - price.data.at > 60 * 60 * 1000;
  const fiat = priceUsd !== null && have > 0n ? fmtUsd(Number(formatEther(have)) * priceUsd) : null;

  async function pay() {
    setBusy(true);
    setMsg(null);
    try {
      await send([{ to: to as Address, data: "0x", value: amount }]);
      setMsg({ ok: true, text: `Sent ${amt} ETH.` });
      setTo("");
      setAmt("");
      await bal.refetch();
      await price.refetch();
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
        Balance <b data-test="balance">{formatEther(have)} ETH</b>
        {fiat && (
          <>
            {" "}
            ≈ <b data-test="usd">{fiat}</b>
            {stale && <span> (price stale)</span>}
          </>
        )}
        {priceUsd === null && chainId === 8453 && <span> · price unavailable</span>}
      </p>
      <Box placeholder="0x… address" value={to} onChange={e => setTo(e.target.value)} data-test="to" />
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        pill="Max"
        onPill={() => setAmt(formatEther(have))}
        data-test="amount"
      />
      {(to || amt) && problem && <p className="fine">{problem}</p>}
      <Go onClick={pay} busy={busy} disabled={!!problem} data-test="send">
        Send
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

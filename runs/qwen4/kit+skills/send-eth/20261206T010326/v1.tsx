import { useState } from "react";
import { encodeFunctionData, formatUnits, isAddress, parseUnits, type Address } from "viem";
import { useBalance } from "wagmi";
import { Box, Gate, Go, Result, Net } from "./ui";
import { errText, send } from "./tx";

export default function App() {
  return <Gate title="Send ETH">{({ address, chainId }) => <Main safe={address} chainId={chainId} />}</Gate>;
}

function Main({ safe, chainId }: { safe: Address; chainId: number }) {
  const bal = useBalance({ address: safe });
  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = bal.data?.value ?? 0n;

  let amount = 0n;
  try {
    amount = all && amt === formatUnits(have, 18) ? have : parseUnits(amt, 18);
  } catch {
    amount = 0n;
  }

  const trimmed = to.trim();
  let problem: string | null = null;
  if (bal.isError) problem = "Could not read your balance.";
  else if (!isAddress(trimmed)) problem = trimmed ? "That is not a valid address." : "Enter an address.";
  else if (amount <= 0n) problem = "Enter an amount.";
  else if (amount > have) problem = "Not enough ETH.";

  async function pay() {
    if (problem) return;
    setBusy(true);
    setMsg(null);
    try {
      await send([{ to: trimmed as Address, data: "0x", value: amount }]);
      setMsg({ ok: true, text: `Sent ${formatUnits(amount, 18)} ETH.` });
      setAmt("");
      setAll(false);
      await bal.refetch();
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
        <b data-test="balance">{formatUnits(have, 18)} ETH</b>
      </p>

      <Box placeholder="0x… address" value={to} onChange={e => setTo(e.target.value)} data-test="to" />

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
        pillOff={have === 0n}
        onPill={() => {
          setAmt(formatUnits(have, 18));
          setAll(true);
        }}
        data-test="amount"
      />

      {(to || amt) && problem && <p className="fine">{problem}</p>}

      <Go onClick={pay} busy={busy} disabled={!!problem || busy} data-test="send">
        Send
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

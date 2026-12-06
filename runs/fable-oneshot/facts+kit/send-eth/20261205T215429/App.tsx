import { useState } from "react";
import { formatEther, isAddress, parseEther, type Address } from "viem";
import { useBalance } from "wagmi";
import { Box, Gate, Go, Result } from "./ui";
import { errText, send } from "./tx";

type Msg = { ok: boolean; text?: string } | null;

export default function App() {
  return <Gate title="Send ETH">{({ address }) => <Main safe={address} />}</Gate>;
}

function Main({ safe }: { safe: Address }) {
  const bal = useBalance({ address: safe });
  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  let amount = 0n;
  let bad = false;
  try {
    amount = parseEther(amt.trim());
  } catch {
    bad = amt.trim() !== "";
  }
  const have = bal.data?.value ?? 0n;
  const dest = to.trim();
  const problem = !isAddress(dest)
    ? "Enter an address."
    : bad
      ? "Enter a number."
      : amount <= 0n
        ? "Enter an amount."
        : amount > have
          ? "Not enough ETH."
          : null;

  async function go() {
    if (problem) return;
    setBusy(true);
    setMsg(null);
    try {
      await send([{ to: dest as Address, data: "0x", value: amount }]);
      setMsg({ ok: true, text: `Sent ${amt.trim()} ETH.` });
      setAmt("");
      await bal.refetch();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        You have <b data-test="balance">{formatEther(have)} ETH</b>
      </p>
      <Box placeholder="0x… address" value={to} onChange={e => setTo(e.target.value)} data-test="to" />
      <Box
        placeholder="0.0"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        pill="Max"
        onPill={() => setAmt(formatEther(have))}
        data-test="amount"
      />
      {(to || amt) && problem && <p className="fine">{problem}</p>}
      <Go onClick={go} busy={busy} disabled={!!problem || busy} data-test="send">
        Send
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

import { useState } from "react";
import { formatEther, isAddress, parseEther, type Address } from "viem";
import { useBalance } from "wagmi";
import { Box, Gate, Go, Result } from "./ui";
import { errText, send } from "./tx";

export default function App() {
  return <Gate title="Send ETH">{({ address }) => <Send safe={address} />}</Gate>;
}

function Send({ safe }: { safe: Address }) {
  const bal = useBalance({ address: safe });
  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let amount = 0n;
  try {
    amount = parseEther(amt);
  } catch {}
  const have = bal.data?.value ?? 0n;
  const problem = !isAddress(to) ? "Enter an address." : amount <= 0n ? "Enter an amount." : amount > have ? "Not enough ETH." : null;

  async function go() {
    setBusy(true);
    setMsg(null);
    try {
      await send([{ to: to as Address, data: "0x", value: amount }]);
      setMsg({ ok: true, text: `Sent ${amt} ETH.` });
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
      <Box placeholder="0.0" inputMode="decimal" unit="ETH" value={amt} onChange={e => setAmt(e.target.value)} data-test="amount" />
      {(to || amt) && problem && <p className="fine">{problem}</p>}
      <Go onClick={go} busy={busy} disabled={!!problem} data-test="send">
        Send
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

import { useState } from "react";
import { formatUnits, getAddress, isAddress, parseUnits, type Address } from "viem";
import { useBalance } from "wagmi";
import { Box, Go, Gate, Result } from "./ui";
import { errText, send } from "./tx";

export default function App() {
  return <Gate title="Send ETH">{({ address }) => <SendEth safe={address} />}</Gate>;
}

const NUMERIC = /^\d*\.?\d*$/;

function SendEth({ safe }: { safe: Address }) {
  const bal = useBalance({ address: safe });

  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = bal.data?.value ?? 0n;
  const decimals = bal.data?.decimals ?? 18;

  let amount = 0n;
  let parsed = false;
  if (amt.trim() !== "" && NUMERIC.test(amt.trim())) {
    try {
      amount = parseUnits(amt.trim(), decimals);
      parsed = true;
    } catch {
      parsed = false;
    }
  }

  let toAddr: Address | null = null;
  if (to.trim() !== "" && isAddress(to.trim())) {
    try {
      toAddr = getAddress(to.trim());
    } catch {
      toAddr = null;
    }
  }

  let problem: string | null = null;
  if (!parsed) problem = amt.trim() === "" ? "Enter an amount." : "That is not a number.";
  else if (amount <= 0n) problem = "Enter an amount.";
  else if (!toAddr) problem = "Enter a valid address.";
  else if (toAddr.toLowerCase() === safe.toLowerCase()) problem = "That is your own wallet.";
  else if (bal.data === undefined) problem = null;
  else if (amount > have) problem = "Not enough ETH — that is more than the balance.";

  async function go() {
    if (problem || !toAddr) return;
    setBusy(true);
    setMsg(null);
    try {
      await send([{ to: toAddr, data: "0x", value: amount }]);
      setMsg({ ok: true, text: `Sent ${amt.trim()} ETH to ${toAddr}.` });
      setAmt("");
      await Promise.all([bal.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        <b data-test="balance">{`${formatUnits(have, decimals)} ETH`}</b> in this wallet
      </p>

      <Box
        placeholder="0x… address"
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
        onPill={() => setAmt(formatUnits(have, decimals))}
        data-test="amount"
      />

      {toAddr && toAddr !== safe && (
        <p className="fine">
          To <b data-test="resolved">{toAddr}</b>
        </p>
      )}

      {(to !== "" || amt !== "") && problem && <p className="fine">{problem}</p>}

      <Go onClick={go} busy={busy} disabled={!!problem || busy} data-test="send">
        Send
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

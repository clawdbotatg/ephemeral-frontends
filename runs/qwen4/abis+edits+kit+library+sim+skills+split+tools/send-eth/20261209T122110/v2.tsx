import { useState } from "react";
import { formatEther, isAddress, parseEther, type Address } from "viem";
import { useBalance } from "wagmi";
import { Box, Gate, Go, Result } from "./ui";
import { errText, send } from "./tx";

export default function App() {
  return <Gate title="Send ETH">{({ address, chainId }) => <Main safe={address} chainId={chainId} />}</Gate>;
}

function Main({ safe }: { safe: Address; chainId: number }) {
  const bal = useBalance({ address: safe });
  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = bal.data?.value ?? 0n;
  const symbol = bal.data?.symbol ?? "ETH";

  let amount = 0n;
  let badAmount = false;
  try {
    if (amt.trim() !== "") {
      if (!/^\d*\.?\d*$/.test(amt.trim()) || amt.trim() === "." || amt.split(".")[1]?.length > 18) badAmount = true;
      else amount = parseEther(amt.trim() || "0");
    } else badAmount = true;
  } catch {
    badAmount = true;
  }

  const problem = !isAddress(to)
    ? "Enter a valid address."
    : to.toLowerCase() === safe.toLowerCase()
      ? "That is your own wallet."
      : badAmount
        ? "Enter an amount."
        : amount <= 0n
          ? "Enter an amount."
          : amount > have
            ? "Not enough ETH for that amount."
            : null;

  async function pay() {
    setBusy(true);
    setMsg(null);
    try {
      await send([{ to: to as Address, data: "0x", value: amount }]);
      setMsg({ ok: true, text: `Sent ${amt.trim()} ${symbol}.` });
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
        <b data-test="balance">
          {formatEther(have)} {symbol}
        </b>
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

import { useState } from "react";
import { formatUnits, isAddress, parseUnits, type Address } from "viem";
import { useBalance } from "wagmi";
import { Box, Gate, Go, Net, Result } from "./ui";
import { errText, send } from "./tx";

export default function App() {
  return (
    <Gate title="Send ETH">
      {({ address, chainId }) => <Main safe={address} chainId={chainId} />}
    </Gate>
  );
}

function Main({ safe, chainId }: { safe: Address; chainId: number }) {
  const bal = useBalance({ address: safe });

  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = bal.data?.value ?? 0n;

  // Whole coins typed → bigint wei, string maths only. No floats anywhere.
  let amount = 0n;
  let badNumber = false;
  const text = amt.trim();
  if (text.length > 0) {
    try {
      amount = parseUnits(text, 18);
    } catch {
      badNumber = true;
    }
  }

  const problem =
    !isAddress(to.trim())
      ? "Enter a valid address."
      : badNumber
        ? "That is not a number."
        : amount <= 0n
          ? "Enter an amount."
          : amount > have
            ? "Not enough ETH — the wallet also pays gas."
            : null;

  async function pay() {
    if (problem) return;
    setBusy(true);
    setMsg(null);
    try {
      await send([{ to: to.trim() as Address, data: "0x", value: amount }]);
      setMsg({ ok: true, text: `Sent ${text} ETH.` });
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
      <Net chainId={chainId} />
      <p className="fine">
        <b data-test="balance">{`${formatUnits(have, 18)} ETH`}</b>
      </p>
      <Box
        placeholder="0x… address"
        value={to}
        onChange={e => {
          setTo(e.target.value);
          setMsg(null);
        }}
        data-test="to"
      />
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => {
          setAmt(e.target.value);
          setMsg(null);
        }}
        data-test="amount"
      />
      {(to.length > 0 || amt.length > 0) && problem && <p className="err">{problem}</p>}
      <Go onClick={pay} busy={busy} disabled={!!problem} data-test="send">
        Send
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

import { useState } from "react";
import { formatUnits, isAddress, parseUnits, type Address } from "viem";
import { useBalance } from "wagmi";
import { Box, Gate, Go, Net, Result, White } from "./ui";
import { errText, send } from "./tx";

// A small buffer so "Max" and the balance check leave room for gas.
// 21,000 gas at up to ~5 gwei, rounded up generously, is well under 0.00011 ETH.
const GAS_BUFFER = 110000000000000n; // 0.00011 ETH

export default function App() {
  return <Gate title="Send ETH">{({ address }) => <SendEth safe={address} />}</Gate>;
}

function SendEth({ safe }: { safe: Address }) {
  const bal = useBalance({ address: safe });

  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let amount = 0n;
  try {
    amount = parseUnits(amt || "0", 18); // string → bigint, no floats
  } catch {}

  const have = bal.data?.value ?? 0n;
  const spendable = have > GAS_BUFFER ? have - GAS_BUFFER : 0n;

  const problem = !isAddress(to)
    ? "Enter a valid 0x… address."
    : !amt.trim()
      ? "Enter an amount."
      : amount <= 0n
        ? "Enter an amount above zero."
        : amount > spendable
          ? "Not enough ETH — leave a little for gas."
          : null;

  function onMax() {
    if (spendable > 0n) {
      setAmt(formatUnits(spendable, 18));
    } else {
      setAmt("0");
    }
  }

  async function pay() {
    setBusy(true);
    setMsg(null);
    try {
      await send([{ to: to as Address, data: "0x", value: amount }]);
      setMsg({ ok: true, text: `Sent ${amt} ETH to ${to}.` });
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
      <Net chainId={bal.data ? undefined : undefined} />
      <p className="fine">
        You have <b data-test="balance">{formatUnits(have, 18)} ETH</b>
      </p>
      <Box placeholder="0x… address" value={to} onChange={e => setTo(e.target.value)} data-test="to" />
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        pill="Max"
        onPill={onMax}
        data-test="amount"
      />
      {(to || amt) && problem && <p className="err">{problem}</p>}
      <Go onClick={pay} busy={busy} disabled={!!problem || bal.isError} data-test="send">
        Send
      </Go>
      {bal.isError && (
        <White onClick={() => bal.refetch()} data-test="retry">
          Retry balance
        </White>
      )}
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

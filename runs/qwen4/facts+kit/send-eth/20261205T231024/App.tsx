import { useState } from "react";
import { formatUnits, isAddress, parseEther, type Address } from "viem";
import { useBalance } from "wagmi";
import { Box, Gate, Go, Net, Result } from "./ui";
import { errText, send } from "./tx";

export default function App() {
  return (
    <Gate title="Send ETH">
      {({ address, chainId }) => <SendEth safe={address} chainId={chainId} />}
    </Gate>
  );
}

type Parsed = { ok: true; value: bigint } | { ok: false; why: string };

// Text → wei, never through a float. Rejects anything that is not a plain decimal.
function parseEth(input: string): Parsed {
  const t = input.trim();
  if (!t) return { ok: false, why: "Enter an amount." };
  if (!/^\d*\.?\d*$/.test(t)) return { ok: false, why: "Numbers only, like 0.25." };
  const [int, frac] = t.split(".");
  const whole = int === "" ? "0" : int;
  if (frac !== undefined && frac.length > 18) return { ok: false, why: "At most 18 decimals." };
  try {
    return { ok: true, value: parseEther(`${whole}.${frac ?? "0"}`) };
  } catch {
    return { ok: false, why: "Numbers only, like 0.25." };
  }
}

function SendEth({ safe, chainId }: { safe: Address; chainId: number }) {
  const bal = useBalance({ address: safe });

  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = bal.data?.value ?? 0n;
  const balanceText = formatUnits(have, 18);

  const toText = to.trim();
  const amtText = amt.trim();
  const addrOk = isAddress(toText);
  const parsed = parseEth(amtText);
  const amount = parsed.ok ? parsed.value : 0n;

  let problem: string | null = null;
  if (!addrOk) problem = toText ? "That is not a valid address." : "Enter a destination address.";
  else if (!parsed.ok) problem = parsed.why;
  else if (parsed.value <= 0n) problem = "Enter an amount.";
  else if (parsed.value > have) problem = `Not enough ETH. You have ${balanceText} ETH.`;

  const sendable = !problem && addrOk && parsed.ok;

  async function submit() {
    if (!sendable || !addrOk || !parsed.ok) return;
    setBusy(true);
    setMsg(null);
    try {
      // Plain ETH: one call, no data. One request to the wallet.
      await send([{ to: toText as Address, data: "0x", value: parsed.value }]);
      setMsg({ ok: true, text: `Sent ${amtText} ETH.` });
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
        You have <b data-test="balance">{balanceText} ETH</b>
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
        onPill={() => setAmt(balanceText)}
        data-test="amount"
      />

      {(toText || amtText) && problem && <p className="fine">{problem}</p>}

      {sendable && parsed.ok && (
        <p className="fine">
          Sending <b>{formatUnits(parsed.value, 18)} ETH</b> to {toText}.
        </p>
      )}

      <Go onClick={submit} busy={busy} disabled={!sendable || busy} data-test="send">
        Send
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

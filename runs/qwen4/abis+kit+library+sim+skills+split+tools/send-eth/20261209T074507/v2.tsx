import { useState } from "react";
import { encodeFunctionData, formatUnits, isAddress, parseEther, type Address } from "viem";
import { useBalance } from "wagmi";
import { Box, Gate, Go, KV, Result, White } from "./ui";
import { errText, send } from "./tx";

export default function App() {
  return (
    <Gate title="Send ETH">
      {({ address, chainId }) => <SendEth safe={address} chainId={chainId} />}
    </Gate>
  );
}

function SendEth({ safe, chainId }: { safe: Address; chainId: number }) {
  const bal = useBalance({ address: safe });
  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = bal.data?.value ?? 0n;

  let amount = 0n;
  let parseError: string | null = null;
  try {
    amount = amt.trim() === "" ? 0n : parseEther(amt.trim());
  } catch {
    parseError = "Enter a plain number, up to 18 decimals (like 1.5).";
  }

  const problem =
    parseError ??
    (!isAddress(to.trim())
      ? "Enter a valid address."
      : amount <= 0n
        ? "Enter an amount."
        : amount > have
          ? "Not enough ETH for that amount."
          : null);

  async function go() {
    setBusy(true);
    setMsg(null);
    try {
      await send([{ to: to.trim() as Address, data: "0x", value: amount }]);
      setMsg({ ok: true, text: `Sent ${amt.trim()} ETH to ${to.trim()}` });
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
      <h2>Send ETH</h2>
      <p className="fine">
        Wallet balance:{" "}
        <b data-test="balance">
          {bal.data ? `${formatUnits(bal.data.value, 18)} ETH` : "…"}
        </b>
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
        pillOff={have === 0n}
        onPill={() => {
          if (!bal.data) return;
          setAmt(formatUnits(bal.data.value, 18));
        }}
        data-test="amount"
      />

      {(to || amt) && problem && <p className="err">{problem}</p>}

      <KV
        rows={[
          ["Sending", amt.trim() ? `${amt.trim()} ETH` : "—"],
          ["To", isAddress(to.trim()) ? to.trim() : "not set"],
          ["Network", `chain ${chainId}`],
        ]}
      />

      <Go onClick={go} busy={busy} disabled={!!problem || !bal.data} data-test="send">
        Send
      </Go>
      <White onClick={() => { setTo(""); setAmt(""); setMsg(null); }} data-test="reset">
        Start over
      </White>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

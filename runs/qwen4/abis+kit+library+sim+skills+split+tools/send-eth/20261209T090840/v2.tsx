import { useState } from "react";
import { formatUnits, isAddress, parseUnits, type Address } from "viem";
import { useBalance } from "wagmi";
import { Box, Gate, Go, Result } from "./ui";
import { errText, send } from "./tx";

export default function App() {
  return (
    <Gate title="Send ETH">{({ address, chainId }) => <SendEth safe={address} chainId={chainId} />}</Gate>
  );
}

function SendEth({ safe, chainId }: { safe: Address; chainId: number }) {
  const bal = useBalance({ address: safe });
  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = bal.data?.value ?? 0n;

  let wei = 0n;
  let badAmount = "";
  if (amt.trim() !== "") {
    if (!/^\d*\.?\d*$/.test(amt.trim())) badAmount = "Only digits and one dot.";
    else {
      const dec = amt.includes(".") ? amt.split(".")[1].length : 0;
      if (dec > 18) badAmount = "At most 18 decimals.";
      else {
        try {
          wei = parseUnits(amt.trim() === "." ? "0" : amt.trim(), 18);
        } catch {
          badAmount = "Enter a number.";
        }
      }
    }
  }

  const toIsAddr = isAddress(to);
  const self = toIsAddr && to.toLowerCase() === safe.toLowerCase();

  const problem =
    !toIsAddr
      ? to.trim() === ""
        ? "Enter an address."
        : "That is not a valid address."
      : self
        ? "That is this wallet's own address."
        : badAmount
          ? badAmount
          : wei <= 0n
            ? "Enter an amount."
            : wei > have
              ? "Not enough ETH for that amount."
              : wei === have
                ? "Leave a little ETH for the network fee."
                : null;

  async function submit() {
    if (problem) return;
    setBusy(true);
    setMsg(null);
    try {
      await send([{ to: to as Address, data: "0x", value: wei }]);
      setMsg({ ok: true, text: `Sent ${amt} ETH to ${to}.` });
      setAmt("");
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
      await bal.refetch();
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        <b data-test="balance">{`${formatUnits(have, 18)} ETH`}</b> on chain {chainId}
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
        onPill={() => setAmt(formatUnits(have > 10n ** 15n ? have - 10n ** 15n : have, 18))}
        data-test="amount"
      />

      {(to || amt) && problem && <p className="fine">{problem}</p>}

      <Go onClick={submit} busy={busy} disabled={!!problem} data-test="send">
        Send
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

import { useState } from "react";
import { formatEther, getAddress, isAddress, parseEther, type Address, type Hex } from "viem";
import { useBalance } from "wagmi";
import { Box, Gate, Go, KV, Net, Result } from "./ui";
import { errText, send, type Call } from "./tx";

export default function App() {
  return (
    <Gate title="Send ETH">
      {({ address, chainId }) => <Main safe={address} chainId={chainId} />}
    </Gate>
  );
}

const AMOUNT_RE = /^(\d+(\.\d{0,18})?|\.\d{1,18})$/;

function Main({ safe, chainId }: { safe: Address; chainId: number }) {
  const bal = useBalance({ address: safe });
  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = bal.data?.value ?? 0n;

  let amountWei = 0n;
  let parseError: string | null = null;
  const trimmed = amt.trim();
  if (trimmed.length > 0) {
    if (!AMOUNT_RE.test(trimmed)) {
      parseError = "Use plain numbers only, e.g. 1.5 (max 18 decimals).";
    } else {
      try {
        amountWei = parseEther(trimmed);
      } catch {
        parseError = "That is not a number.";
      }
    }
  }

  const toTrimmed = to.trim();
  const toOk = toTrimmed.length === 0 ? false : isAddress(toTrimmed);
  const toChecksum = toOk ? getAddress(toTrimmed) : null;

  const problem = !toOk
    ? toTrimmed.length === 0
      ? null
      : "Enter a valid 0x… address."
    : amountWei === 0n
      ? parseError ?? "Enter an amount."
      : parseError
        ? parseError
        : amountWei >= have
          ? `Not enough ETH. You have ${formatEther(have)} ETH and the wallet also needs gas.`
          : bal.isLoading || bal.isError
            ? "Waiting for your balance…"
            : null;

  const shownProblem = problem && (toTrimmed.length > 0 || trimmed.length > 0 || bal.isError) ? problem : null;

  async function pay() {
    if (!toChecksum || amountWei <= 0n) return;
    setBusy(true);
    setMsg(null);
    try {
      const calls: Call[] = [{ to: toChecksum, data: "0x" as Hex, value: amountWei }];
      await send(calls);
      setMsg({ ok: true, text: `Sent ${trimmed} ETH to ${toChecksum}.` });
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
        <b data-test="balance">{formatEther(have)} ETH</b>
      </p>

      <Box
        placeholder="0x… recipient"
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
        onPill={() => {
          // Keep a little back for gas: 1% of the balance.
          setAmt(formatEther(have - have / 100n));
        }}
        data-test="amount"
      />

      {shownProblem && <p className="err">{shownProblem}</p>}

      <KV
        rows={[
          ["Wallet", safe],
          ["Network", chainId === 1 ? "Ethereum" : chainId === 8453 ? "Base" : `chain ${chainId}`],
          ["Recipient", toChecksum ?? "— not an address yet"],
        ]}
      />

      <Go onClick={pay} busy={busy} disabled={!!problem} data-test="send">
        Send
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

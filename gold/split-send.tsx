import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, isAddress, parseUnits, type Address } from "viem";
import { useReadContract } from "wagmi";
import { Gate, Go, Only, Result, White } from "./ui";
import { errText, send } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals

export default function App() {
  return <Gate title="Send to many">{({ address, chainId }) => (chainId === 8453 ? <Many safe={address} /> : <Only app="Send to many" nets={[8453]} />)}</Gate>;
}

type Row = { to: string; amt: string };
const units = (s: string) => {
  try {
    return parseUnits(s.trim(), 6);
  } catch {
    return 0n;
  }
};

function Many({ safe }: { safe: Address }) {
  const bal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const [rows, setRows] = useState<Row[]>([{ to: "", amt: "" }]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const set = (i: number, r: Partial<Row>) => setRows(rows.map((x, j) => (j === i ? { ...x, ...r } : x)));

  // a row the user left wholly empty is skipped; a half-filled one is a mistake
  const used = rows.filter(r => r.to.trim() || r.amt.trim());
  const total = used.reduce((s, r) => s + units(r.amt), 0n);
  const have = bal.data ?? 0n;
  const problem = !used.length
    ? "Add an address and an amount."
    : used.some(r => !isAddress(r.to.trim()))
      ? "One address is not valid."
      : used.some(r => units(r.amt) <= 0n)
        ? "Every row needs an amount."
        : total > have
          ? "Not enough USDC."
          : null;

  async function go() {
    if (problem || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      await send(used.map(r => ({ to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [r.to.trim() as Address, units(r.amt)] }) })));
      setMsg({ ok: true, text: `Sent ${formatUnits(total, 6)} USDC to ${used.length} address${used.length > 1 ? "es" : ""}.` });
      setRows([{ to: "", amt: "" }]);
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
        You have <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>
      {rows.map((r, i) => (
        <div key={i} style={{ display: "flex", gap: 8 }}>
          <input style={{ flex: 2, minWidth: 0 }} placeholder="0x…" value={r.to} onChange={e => set(i, { to: e.target.value })} data-test={`to-${i}`} />
          <input style={{ flex: 1, minWidth: 0 }} placeholder="0.00" inputMode="decimal" value={r.amt} onChange={e => set(i, { amt: e.target.value })} data-test={`amount-${i}`} />
        </div>
      ))}
      <White onClick={() => setRows([...rows, { to: "", amt: "" }])} data-test="add">
        Add a row
      </White>
      <p className="fine">
        Total: <b data-test="total">{formatUnits(total, 6)} USDC</b>
      </p>
      {used.length > 0 && problem && <p className="fine">{problem}</p>}
      <Go onClick={go} busy={busy} disabled={busy || !!problem} data-test="send">
        Send
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

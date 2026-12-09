import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, parseAbi, parseUnits, type Address } from "viem";
import { useReadContracts } from "wagmi";
import { Box, Gate, Go, Only, Result, White } from "./ui";
import { errText, send, type Call } from "./tx";

const USDS: Address = "0xdC035D45d973E3EC169d2276DDab16f1e407384F";
const SUSDS: Address = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"; // ERC-4626 vault over USDS
const abi = parseAbi([
  "function deposit(uint256 assets, address receiver) returns (uint256)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256)",
  "function maxWithdraw(address owner) view returns (uint256)",
  "function ssr() view returns (uint256)",
]);

export default function App() {
  return <Gate title="Sky savings">{({ address, chainId }) => (chainId === 1 ? <Aave safe={address} /> : <Only app="Sky savings" nets={[1]} />)}</Gate>;
}

function Aave({ safe }: { safe: Address }) {
  const r = useReadContracts({
    allowFailure: false,
    contracts: [
      { address: USDS, abi: erc20Abi, functionName: "balanceOf", args: [safe] },
      { address: SUSDS, abi, functionName: "maxWithdraw", args: [safe] },
      { address: SUSDS, abi: erc20Abi, functionName: "balanceOf", args: [safe] },
      { address: SUSDS, abi, functionName: "ssr" },
    ],
  });
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false); // Max was pressed: withdraw everything, whatever it has grown to
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let amount = 0n;
  try {
    amount = parseUnits(amt, 18);
  } catch {}
  const wallet = r.data?.[0] ?? 0n;
  const pos = r.data?.[1] ?? 0n;
  const shares = r.data?.[2] ?? 0n;
  // ssr is a per-second growth factor in ray (1e27). A year of it, as a percent:
  const rate = r.data ? (Math.exp(Math.log(Number(r.data[3]) / 1e27) * 31_536_000) - 1) * 100 : null;

  async function go(kind: "deposit" | "withdraw") {
    const calls: Call[] =
      kind === "deposit"
        ? [
            { to: USDS, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [SUSDS, amount] }) },
            { to: SUSDS, data: encodeFunctionData({ abi, functionName: "deposit", args: [amount, safe] }) },
          ]
        : [
            all // everything: redeem all shares, so interest earned meanwhile comes too
              ? { to: SUSDS, data: encodeFunctionData({ abi, functionName: "redeem", args: [shares, safe, safe] }) }
              : { to: SUSDS, data: encodeFunctionData({ abi, functionName: "withdraw", args: [amount, safe, safe] }) },
          ];
    setBusy(kind);
    setMsg(null);
    try {
      await send(calls);
      setMsg({ ok: true, text: kind === "deposit" ? `Deposited ${amt} USDS.` : `Withdrew ${amt} USDS.` });
      setAmt("");
      setAll(false);
      await r.refetch();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        In your wallet: <b data-test="wallet-balance">{formatUnits(wallet, 18)} USDS</b>
      </p>
      <p className="fine">
        In savings: <b data-test="position">{formatUnits(pos, 18)} USDS</b>
      </p>
      <p className="fine">
        Rate: <b data-test="rate">{rate === null ? "…" : rate.toFixed(2)}%</b> a year
      </p>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDS"
        value={amt}
        onChange={e => (setAmt(e.target.value), setAll(false))}
        pill="Max"
        onPill={() => (setAmt(formatUnits(pos, 18)), setAll(true))}
        data-test="amount"
      />
      <Go onClick={() => go("deposit")} busy={busy === "deposit"} disabled={!!busy || amount <= 0n || amount > wallet} data-test="deposit">
        Deposit
      </Go>
      <White onClick={() => go("withdraw")} disabled={!!busy || amount <= 0n || (!all && amount > pos)} data-test="withdraw">
        Withdraw
      </White>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, maxUint256, parseAbi, parseUnits, type Address } from "viem";
import { useReadContracts } from "wagmi";
import { Box, Gate, Go, Only, Result, White } from "./ui";
import { errText, send, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB";
const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
]);

export default function App() {
  return <Gate title="Aave USDC">{({ address, chainId }) => (chainId === 8453 ? <Aave safe={address} /> : <Only app="Aave USDC" nets={[8453]} />)}</Gate>;
}

function Aave({ safe }: { safe: Address }) {
  const r = useReadContracts({
    allowFailure: false,
    contracts: [
      { address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] },
      { address: AUSDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] },
    ],
  });
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false); // Max was pressed: withdraw everything, whatever it has grown to
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let amount = 0n;
  try {
    amount = parseUnits(amt, 6);
  } catch {}
  const wallet = r.data?.[0] ?? 0n;
  const pos = r.data?.[1] ?? 0n;

  async function go(kind: "deposit" | "withdraw") {
    const calls: Call[] =
      kind === "deposit"
        ? [
            { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, amount] }) },
            { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [USDC, amount, safe, 0] }) },
          ]
        : [{ to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [USDC, all ? maxUint256 : amount, safe] }) }];
    setBusy(kind);
    setMsg(null);
    try {
      await send(calls);
      setMsg({ ok: true, text: kind === "deposit" ? `Deposited ${amt} USDC.` : `Withdrew ${amt} USDC.` });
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
        In your wallet: <b data-test="wallet-balance">{formatUnits(wallet, 6)} USDC</b>
      </p>
      <p className="fine">
        In Aave: <b data-test="position">{formatUnits(pos, 6)} USDC</b>
      </p>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        value={amt}
        onChange={e => (setAmt(e.target.value), setAll(false))}
        pill="Max"
        onPill={() => (setAmt(formatUnits(pos, 6)), setAll(true))}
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

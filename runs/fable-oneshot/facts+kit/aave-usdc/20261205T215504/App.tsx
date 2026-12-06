import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, maxUint256, parseAbi, parseUnits, type Address } from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB";

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
]);

type Msg = { ok: boolean; text?: string } | null;

export default function App() {
  return (
    <Gate title="Aave USDC">
      {({ address, chainId }) => (chainId === 8453 ? <Main safe={address} /> : <Only app="Aave USDC" nets={[8453]} />)}
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const wallet = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const pos = useReadContract({ address: AUSDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<Msg>(null);

  let amount = 0n;
  try {
    amount = parseUnits(amt.trim(), 6);
  } catch {}
  const have = wallet.data ?? 0n;
  const position = pos.data ?? 0n;
  const canDeposit = amount > 0n && amount <= have;
  const canWithdraw = position > 0n && amount > 0n && (all || amount <= position);

  async function run(kind: "deposit" | "withdraw") {
    setBusy(kind);
    setMsg(null);
    try {
      let calls: Call[];
      if (kind === "deposit") {
        calls = [
          { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, amount] }) },
          { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [USDC, amount, safe, 0] }) },
        ];
      } else {
        calls = [
          {
            to: POOL,
            data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [USDC, all ? maxUint256 : amount, safe] }),
          },
        ];
      }
      await send(calls);
      setMsg({ ok: true, text: kind === "deposit" ? `Deposited ${amt.trim()} USDC.` : all ? "Withdrew everything." : `Withdrew ${amt.trim()} USDC.` });
      setAmt("");
      setAll(false);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      await Promise.all([wallet.refetch(), pos.refetch()]);
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        In your wallet <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>
      <p className="fine">
        In Aave <b data-test="position">{formatUnits(position, 6)} USDC</b>
      </p>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        value={amt}
        onChange={e => {
          setAmt(e.target.value);
          setAll(false);
        }}
        pill="Max"
        onPill={() => {
          setAmt(formatUnits(position, 6));
          setAll(true);
        }}
        data-test="amount"
      />
      {amount > 0n && !canDeposit && !canWithdraw && <p className="fine">Not enough USDC.</p>}
      <Go onClick={() => run("deposit")} busy={busy === "deposit"} disabled={!canDeposit || busy !== null} data-test="deposit">
        Deposit
      </Go>
      <Go onClick={() => run("withdraw")} busy={busy === "withdraw"} disabled={!canWithdraw || busy !== null} data-test="withdraw">
        Withdraw
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

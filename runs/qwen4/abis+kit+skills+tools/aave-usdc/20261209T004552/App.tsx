import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, maxUint256, parseUnits, type Address, type Hex } from "viem";
import { useQuery } from "@tanstack/react-query";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave V3 Pool, Base
const A_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // Aave aUSDC, Base

const poolAbi = [
  { type: "function", name: "supply", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "onBehalfOf", type: "address" }, { name: "referralCode", type: "uint16" }], outputs: [] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "to", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
] as const;

const aTokenAbi = [
  { type: "function", name: "scaledBalanceOf", stateMutability: "view", inputs: [{ name: "user", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
] as const;

const RAY = 10n ** 27n;

export default function App() {
  return (
    <Gate title="Earn interest on USDC">
      {({ address, chainId }) => (chainId === 8453 ? <Earn safe={address} /> : <Only app="Earn" nets={[8453]} />)}
    </Gate>
  );
}

function Earn({ safe }: { safe: Address }) {
  const client = useClient();

  const wallet = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const scaled = useReadContract({ address: A_USDC, abi: aTokenAbi, functionName: "scaledBalanceOf", args: [safe] });
  const index = useReadContract({ address: POOL, abi: poolAbi.length ? [] : [], functionName: "x" as never } as never); // placeholder avoided below
  void index;
  const allowance = useReadContract({ address: USDC, abi: erc20Abi, functionName: "allowance", args: [safe, POOL] });

  // Liquidity index changes slowly; read it through react-query and refresh with the rest.
  const idx = useQuery({
    queryKey: ["aave-income-index", POOL, USDC],
    queryFn: async () =>
      client.readContract({ address: POOL, abi: [{ type: "function", name: "getReserveNormalizedIncome", stateMutability: "view", inputs: [{ name: "asset", type: "address" }], outputs: [{ name: "", type: "uint256" }] }], functionName: "getReserveNormalizedIncome", args: [USDC] }) as Promise<bigint>,
  });

  const have = wallet.data ?? 0n;
  const shares = scaled.data ?? 0n;
  const pos = idx.data !== undefined ? (shares * idx.data) / RAY : 0n;

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<null | "deposit" | "withdraw">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let amount = 0n;
  let parseError = false;
  try {
    amount = parseUnits(amt, 6); // string → bigint, no floats
  } catch {
    parseError = true;
  }

  const needApprove = !all && amount > 0n && (allowance.data ?? 0n) < amount;

  const depositProblem =
    parseError ? "Enter a valid amount." : amount <= 0n ? "Enter an amount." : amount > have ? "Not enough USDC in your wallet." : null;
  const withdrawProblem =
    parseError ? "Enter a valid amount." : !all && amount <= 0n ? "Enter an amount." : !all && amount > pos ? "More than your Aave position." : null;

  async function refresh() {
    await Promise.all([wallet.refetch(), scaled.refetch(), idx.refetch(), allowance.refetch()]);
  }

  async function run(kind: "deposit" | "withdraw") {
    setBusy(kind);
    setMsg(null);
    try {
      const calls: Call[] = [];
      if (kind === "deposit") {
        if (needApprove) {
          calls.push({ to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, amount] }) });
        }
        calls.push({ to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [USDC, amount, safe, 0] }) });
        await send(calls);
        setMsg({ ok: true, text: `Deposited ${formatUnits(amount, 6)} USDC.` });
      } else {
        // amount = 0 tells Aave to withdraw the whole underlying balance — nothing left behind.
        const out = all ? 0n : amount;
        calls.push({ to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [USDC, out, safe] }) });
        await send(calls);
        setMsg({ ok: true, text: `Withdrew ${all ? "your whole position" : `${formatUnits(amount, 6)} USDC`}.` });
      }
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        In your wallet: <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>
      <p className="fine">
        Earning in Aave: <b data-test="position">{formatUnits(pos, 6)} USDC</b>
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
        pillOff={all}
        onPill={() => {
          setAmt(formatUnits(pos, 6));
          setAll(true);
        }}
        data-test="amount"
      />

      <Go onClick={() => run("deposit")} busy={busy === "deposit"} disabled={!!depositProblem || busy !== null} data-test="deposit">
        Deposit
      </Go>
      <Go onClick={() => run("withdraw")} busy={busy === "withdraw"} disabled={!!withdrawProblem || busy !== null} data-test="withdraw">
        Withdraw
      </Go>

      {all && <p className="fine">Withdrawing your whole position. Interest keeps accruing until it lands, so we withdraw everything.</p>}
      {needApprove && <p className="fine">You will approve {formatUnits(amount, 6)} USDC for Aave, then deposit — one signature.</p>}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

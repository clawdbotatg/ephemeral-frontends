import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, maxUint256, parseUnits, type Address } from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base USDC, 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave V3 Pool on Base
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aUSDC, 6 decimals

const poolAbi = [
  {
    name: "deposit",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "onBehalfOf", type: "address" },
      { name: "referral", type: "uint16" },
    ],
    outputs: [],
  },
  {
    name: "withdraw",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "to", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

export default function App() {
  return (
    <Gate title="Earn on USDC">
      {({ address, chainId }) =>
        chainId === 8453 ? <Earn safe={address} /> : <Only app="Earn on USDC" nets={[8453]} />
      }
    </Gate>
  );
}

function Earn({ safe }: { safe: Address }) {
  const walletBal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const position = useReadContract({
    address: AUSDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false); // Max: whole position, no dust left
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = walletBal.data ?? 0n;
  const pos = position.data ?? 0n;

  let amount = 0n;
  try {
    amount = parseUnits(amt, 6); // string → bigint, no floats
  } catch {}

  let problem: string | null = null;
  let depProblem: string | null = null;
  let wdProblem: string | null = null;
  if (amount <= 0n) {
    problem = "Enter an amount.";
    depProblem = problem;
    wdProblem = problem;
  } else if (all) {
    // whole position: always valid
  } else if (amount > have) {
    problem = "Not enough USDC in your wallet.";
    depProblem = problem;
    wdProblem = null; // handled below
  } else if (amount > pos) {
    problem = "More than you have in Aave.";
    depProblem = null;
    wdProblem = "More than you have in Aave.";
  }

  async function run(kind: "deposit" | "withdraw") {
    const calls: Call[] = [];
    if (kind === "deposit") {
      const toApprove = amount > (have / 1n) ? amount : amount; // exact amount
      calls.push({
        to: USDC,
        data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, toApprove] }),
      });
      calls.push({
        to: POOL,
        data: encodeFunctionData({ abi: poolAbi, functionName: "deposit", args: [USDC, amount, safe, 0] }),
      });
    } else {
      const toWithdraw = all ? pos : amount;
      if (toWithdraw > 0n) {
        calls.push({
          to: POOL,
          data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [USDC, toWithdraw, safe] }),
        });
      }
    }
    setBusy(kind);
    setMsg(null);
    try {
      await send(calls); // approve + deposit as ONE request
      setMsg({ ok: true, text: kind === "deposit" ? `Deposited ${amt} USDC into Aave.` : `Withdrew ${amt} USDC from Aave.` });
      setAmt("");
      setAll(false);
      await Promise.all([walletBal.refetch(), position.refetch()]);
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
        In Aave: <b data-test="position">{formatUnits(pos, 6)} USDC</b>
      </p>

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        value={amt}
        onChange={(e) => {
          setAmt(e.target.value);
          setAll(false);
        }}
        pill="Max"
        pillOff={pos === 0n}
        onPill={() => {
          setAmt(formatUnits(pos, 6));
          setAll(true);
        }}
        data-test="amount"
      />

      {problem && (amt || all) && <p className="fine">{problem}</p>}

      <Go
        onClick={() => run("deposit")}
        busy={busy === "deposit"}
        disabled={busy !== null || !!depProblem}
        data-test="deposit"
      >
        Deposit
      </Go>
      <Go
        onClick={() => run("withdraw")}
        busy={busy === "withdraw"}
        disabled={busy !== null || !!wdProblem}
        data-test="withdraw"
      >
        Withdraw
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseUnits,
  type Address,
} from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result, White } from "./ui";
import { errText, send, type Call } from "./tx";

// Base (8453)
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aUSDC position token

const poolAbi = [
  {
    type: "function",
    name: "supply",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "onBehalfOf", type: "address" },
      { name: "referralCode", type: "uint16" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "to", type: "address" },
    ],
    outputs: [],
  },
] as const;

export default function App() {
  return (
    <Gate title="Aave USDC Savings">
      {({ address, chainId }) =>
        chainId === 8453 ? <Aave safe={address} /> : <Only app="Aave USDC Savings" nets={[8453]} />
      }
    </Gate>
  );
}

function Aave({ safe }: { safe: Address }) {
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
  const [all, setAll] = useState(false); // Max was pressed: withdraw the whole position
  const [busyDeposit, setBusyDeposit] = useState(false);
  const [busyWithdraw, setBusyWithdraw] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = walletBal.data ?? 0n;
  const pos = position.data ?? 0n;

  let amount: bigint | null = null;
  try {
    amount = parseUnits(amt, 6); // string -> bigint, integer math only
    if (amount <= 0n) amount = null;
  } catch {
    amount = null;
  }

  const depositProblem =
    amount === null
      ? amt
        ? "Enter a valid amount."
        : "Enter an amount."
      : amount > have
        ? "Not enough USDC in the wallet."
        : null;
  const withdrawProblem =
    !all && amount === null
      ? amt
        ? "Enter a valid amount."
        : "Enter an amount."
      : !all && amount !== null && amount > pos
        ? "More than your Aave position."
        : all && pos === 0n
          ? "Nothing deposited yet."
          : null;

  async function deposit() {
    if (amount === null) return;
    setBusyDeposit(true);
    setMsg(null);
    try {
      const calls: Call[] = [
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [POOL, amount], // exact amount, never unlimited
          }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "supply",
            args: [USDC, amount, safe, 0],
          }),
        },
      ];
      await send(calls); // one batch = one wallet signature
      setMsg({ ok: true, text: `Deposited ${amt} USDC.` });
      setAmt("");
      setAll(false);
      await Promise.all([walletBal.refetch(), position.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusyDeposit(false);
    }
  }

  async function withdraw() {
    // Max path or typed full position: take everything so nothing is left behind.
    const sendMax = all || (amount !== null && amount === pos);
    const sendAmount = sendMax ? maxUint256 : amount;
    if (sendAmount === null) return;
    setBusyWithdraw(true);
    setMsg(null);
    try {
      await send([
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "withdraw",
            args: [USDC, sendAmount, safe],
          }),
        },
      ]);
      setMsg({ ok: true, text: sendMax ? "Withdrew the whole position." : `Withdrew ${amt} USDC.` });
      setAmt("");
      setAll(false);
      await Promise.all([walletBal.refetch(), position.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusyWithdraw(false);
    }
  }

  const busy = busyDeposit || busyWithdraw;
  const hint = depositProblem ?? withdrawProblem;

  return (
    <div className="stack">
      <p className="fine">
        In wallet: <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>
      <p className="fine">
        In Aave: <b data-test="position">{formatUnits(pos, 6)} USDC</b>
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
        pillOff={pos === 0n}
        onPill={() => {
          setAmt(formatUnits(pos, 6));
          setAll(true);
        }}
        data-test="amount"
      />

      {(amt || all) && hint && <p className="fine">{hint}</p>}

      <Go
        onClick={deposit}
        busy={busyDeposit}
        disabled={busy || !!depositProblem}
        data-test="deposit"
      >
        Deposit
      </Go>
      <White
        onClick={withdraw}
        data-test="withdraw"
        disabled={busy || !!withdrawProblem}
      >
        Withdraw
      </White>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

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
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send, type Call } from "./tx";

// Base (8453) — checked on chain
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aBasUSDC: the position, 6 decimals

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
    outputs: [{ type: "uint256", name: "amountWithdrawn" }],
  },
] as const;

const DEC = 6;
const MAX = /^\d+(\.\d{1,6})?$/;

function usd(n: bigint) {
  return `$${formatUnits(n, DEC)}`;
}

export default function App() {
  return (
    <Gate title="USDC yield">
      {({ address, chainId }) =>
        chainId === 8453 ? <Earn safe={address} /> : <Only app="USDC yield" nets={[8453]} />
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
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<null | "deposit" | "withdraw">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = walletBal.data ?? 0n;
  const pos = position.data ?? 0n;

  let amount: bigint | null = null;
  const trimmed = amt.trim();
  if (trimmed !== "") {
    if (!MAX.test(trimmed)) setMsg(null);
    try {
      const p = parseUnits(trimmed, DEC); // string → bigint, never a float
      if (p > 0n) amount = p;
    } catch {
      amount = null;
    }
  }

  const malformed = trimmed !== "" && amount === null;
  const depositProblem = malformed
    ? "Use digits and up to 6 decimals, like 1.50."
    : amount === null
      ? "Enter an amount."
      : amount > have
        ? "Not enough USDC in the wallet."
        : null;
  const withdrawProblem = malformed
    ? "Use digits and up to 6 decimals, like 1.50."
    : amount === null
      ? "Enter an amount."
      : !all && amount > pos
        ? "That is more than you have in Aave."
        : null;

  const refetchAll = () => {
    void walletBal.refetch();
    void position.refetch();
  };

  async function run(kind: "deposit" | "withdraw") {
    setBusy(kind);
    setMsg(null);
    try {
      const calls: Call[] =
        kind === "deposit"
          ? [
              // approve the exact amount, then supply — one signature
              {
                to: USDC,
                data: encodeFunctionData({
                  abi: erc20Abi,
                  functionName: "approve",
                  args: [POOL, amount as bigint],
                }),
              },
              {
                to: POOL,
                data: encodeFunctionData({
                  abi: poolAbi,
                  functionName: "supply",
                  args: [USDC, amount as bigint, safe, 0],
                }),
              },
            ]
          : [
              // Max (or a whole-position amount) takes everything: max = all, leaves no dust
              {
                to: POOL,
                data: encodeFunctionData({
                  abi: poolAbi,
                  functionName: "withdraw",
                  args: [USDC, all || amount === pos ? maxUint256 : (amount as bigint), safe],
                }),
              },
            ];
      await send(calls);
      setMsg({
        ok: true,
        text:
          kind === "deposit"
            ? `Deposited ${amt} USDC.`
            : all || amount === pos
              ? "Withdrew your whole position."
              : `Withdrew ${amt} USDC.`,
      });
      setAmt("");
      setAll(false);
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
      refetchAll();
    } finally {
      setBusy(null);
    }
  }

  const busyText =
    busy === "deposit" ? "Depositing in your wallet…" : busy === "withdraw" ? "Withdrawing in your wallet…" : undefined;

  return (
    <div className="stack">
      <p className="fine">
        In your wallet{" "}
        <b data-test="wallet-balance">
          {formatUnits(have, DEC)} USDC
        </b>{" "}
        ({usd(have)})
      </p>

      <p className="fine">
        In Aave{" "}
        <b data-test="position">
          {formatUnits(pos, DEC)} USDC
        </b>{" "}
        ({usd(pos)}) — total{" "}
        <b data-test="total">
          {formatUnits(have + pos, DEC)} USDC
        </b>{" "}
        ({usd(have + pos)})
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
          setAmt(formatUnits(pos, DEC));
          setAll(true);
        }}
        data-test="amount"
      />

      <Go
        onClick={() => run("deposit")}
        busy={busy === "deposit"}
        disabled={!!depositProblem || busy !== null}
        data-test="deposit"
      >
        Deposit
      </Go>
      <Go
        onClick={() => run("withdraw")}
        busy={busy === "withdraw"}
        disabled={!!withdrawProblem || busy !== null}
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

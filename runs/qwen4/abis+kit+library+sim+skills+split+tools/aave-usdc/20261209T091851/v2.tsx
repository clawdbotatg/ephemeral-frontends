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
import { Box, Gate, Go, Net, Only, Result } from "./ui";
import { errText, send, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base native USDC, 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave V3 Pool on Base
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aUSDC position token, 6 decimals

const poolAbi = [
  {
    type: "function",
    name: "supply",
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
    type: "function",
    name: "withdraw",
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
    <Gate title="Aave USDC Savings">
      {({ address, chainId }) =>
        chainId === 8453 ? <Earn safe={address} chainId={chainId} /> : <Only app="Aave USDC Savings" nets={[8453]} />
      }
    </Gate>
  );
}

function Earn({ safe, chainId }: { safe: Address; chainId: number }) {
  const wallet = useReadContract({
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
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = wallet.data ?? 0n;
  const pos = position.data ?? 0n;

  let amount = 0n;
  let parseError: string | null = null;
  const typed = amt.trim();
  if (typed !== "") {
    if (!/^\d*\.?\d*$/.test(typed) || (typed.match(/\./g)?.length ?? 0) > 1) {
      parseError = "Use a plain number, e.g. 1.5";
    } else {
      const [whole, frac = ""] = typed.split(".");
      if (frac.length > 6) parseError = "At most 6 decimals (whole cents of a cent).";
      else {
        try {
          amount = parseUnits(typed === "" ? "0" : `${whole || "0"}.${frac}`, 6);
        } catch {
          parseError = "That is not a number.";
        }
      }
    }
  }

  const problem =
    parseError ??
    (typed === ""
      ? "Enter an amount."
      : amount <= 0n
        ? "Enter an amount above 0."
        : amount > pos
          ? "That is more than you have in Aave."
          : null);

  // The deposit-specific problem is checked separately so one button is not
  // blocked by a complaint meant for the other.
  const depositProblem =
    parseError ??
    (typed === "" || amount <= 0n
      ? "Enter an amount above 0."
      : amount > have
        ? "Not enough USDC in your wallet."
        : null);

  async function refetchAll() {
    await Promise.all([wallet.refetch(), position.refetch()]);
  }

  async function deposit() {
    if (depositProblem) return;
    setBusy("deposit");
    setMsg(null);
    try {
      const calls: Call[] = [
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [POOL, amount],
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
      await send(calls);
      setMsg({ ok: true, text: `Deposited ${typed} USDC. It starts earning right away.` });
      setAmt("");
      setAll(false);
      await refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function withdraw() {
    if (problem) return;
    // The position grows every second, so asking for the exact number read a
    // moment ago can leave dust or revert. Withdraw the whole position with
    // maxUint256, which empties it.
    const amountOut = all ? maxUint256 : amount;
    setBusy("withdraw");
    setMsg(null);
    try {
      await send([
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "withdraw",
            args: [USDC, amountOut, safe],
          }),
        },
      ]);
      setMsg({
        ok: true,
        text: all ? "Withdrew your whole Aave position." : `Withdrew ${typed} USDC.`,
      });
      setAmt("");
      setAll(false);
      await refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <Net chainId={chainId} />
      <h2>Earn interest on USDC</h2>

      <p className="fine">
        <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b> in your wallet
      </p>
      <p className="fine">
        <b data-test="position">{formatUnits(pos, 6)} USDC</b> deposited in Aave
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
        onPill={() => {
          setAmt(formatUnits(pos, 6));
          setAll(true);
        }}
        pillOff={pos === 0n}
        data-test="amount"
      />

      {(typed !== "" || all) && (depositProblem || problem) && (
        <p className="fine">{depositProblem ?? problem}</p>
      )}

      <Go onClick={deposit} busy={busy === "deposit"} disabled={!!depositProblem || busy !== null} data-test="deposit">
        Deposit
      </Go>
      <Go
        onClick={withdraw}
        busy={busy === "withdraw"}
        disabled={!!problem || busy !== null || pos === 0n}
        data-test="withdraw"
      >
        Withdraw
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>

      <p className="fine">
        Deposits approve exactly the amount you type, then supply it in the same request — one signature. Aave&apos;s
        USDC balance grows with accrued interest, so withdrawing everything empties the position rather than leaving
        dust.
      </p>
    </div>
  );
}

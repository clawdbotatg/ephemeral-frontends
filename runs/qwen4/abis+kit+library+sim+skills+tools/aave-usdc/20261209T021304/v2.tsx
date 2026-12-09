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
import { errText, send } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool (Base)
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aUSDC (read from the pool)

const poolAbi = [
  {
    name: "supply",
    type: "function",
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
    <Gate title="Earn USDC">
      {({ address, chainId }) =>
        chainId === 8453 ? <Earn safe={address} /> : <Only app="Earn USDC" nets={[8453]} />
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

  let amount = 0n;
  let parseError: string | null = null;
  if (amt.trim() !== "") {
    try {
      if (!/^\d+(\.\d{1,6})?$/.test(amt.trim())) throw new Error();
      amount = parseUnits(amt.trim(), 6);
    } catch {
      parseError = "Enter a USDC amount (up to 6 decimals).";
    }
  }

  // Deposit compares to the wallet balance; withdraw compares to the position.
  function problemFor(kind: "deposit" | "withdraw"): string | null {
    if (parseError) return parseError;
    if (amt.trim() === "" || amount <= 0n) return "Enter an amount.";
    if (kind === "deposit" && amount > have) return "Not enough USDC in your wallet.";
    if (kind === "withdraw" && !all && amount > pos) return "More than your Aave position.";
    return null;
  }

  async function refetchAll() {
    await Promise.all([walletBal.refetch(), position.refetch()]);
  }

  async function deposit() {
    setBusy("deposit");
    setMsg(null);
    try {
      await send([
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
      ]);
      setMsg({ ok: true, text: `Deposited ${amt} USDC. It now earns interest in Aave.` });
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
    setBusy("withdraw");
    setMsg(null);
    try {
      // Max = everything, sent as maxUint256: the position grows each second,
      // so a typed number would leave dust behind.
      const amountOut = all ? maxUint256 : amount;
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
        text: all ? "Withdrew your whole Aave position." : `Withdrew ${amt} USDC.`,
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

  const depProblem = problemFor("deposit");
  const wdnProblem = problemFor("withdraw");

  return (
    <div className="stack">
      <p className="fine">
        In your wallet <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>
      <p className="fine">
        In Aave <b data-test="position">{formatUnits(pos, 6)} USDC</b>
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

      {parseError && <p className="err">{parseError}</p>}

      <Go
        onClick={deposit}
        busy={busy === "deposit"}
        disabled={!!depProblem || busy !== null}
        data-test="deposit"
      >
        Deposit
      </Go>

      <Go
        onClick={withdraw}
        busy={busy === "withdraw"}
        disabled={!!wdnProblem || busy !== null}
        data-test="withdraw"
      >
        Withdraw
      </Go>

      {all && (
        <p className="fine">
          Max sends your whole position, including interest earned since this page loaded.
        </p>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

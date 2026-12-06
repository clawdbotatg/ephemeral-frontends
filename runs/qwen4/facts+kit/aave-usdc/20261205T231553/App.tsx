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

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool
const A_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aUSDC = the position
const DEC = 6;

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
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

/** String → bigint, straight from the text. No floats, ever. Null when it is not a plain number. */
function parseAmount(text: string): bigint | null {
  const t = text.trim();
  if (!/^\d*(\.\d*)?$/.test(t)) return null;
  if (!t || t === ".") return null;
  try {
    return parseUnits(t, DEC);
  } catch {
    return null;
  }
}

export default function App() {
  return (
    <Gate title="Aave savings">
      {({ address, chainId }) =>
        chainId === 8453 ? <Savings safe={address} /> : <Only app="Aave savings" nets={[8453]} />
      }
    </Gate>
  );
}

function Savings({ safe }: { safe: Address }) {
  // USDC sitting in the Safe itself.
  const wallet = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  // aUSDC balanceOf = the position, in USDC, growing every second.
  const position = useReadContract({
    address: A_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<null | "deposit" | "withdraw">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = wallet.data ?? 0n;
  const deposited = position.data ?? 0n;
  const loading = wallet.isLoading || position.isLoading;

  const raw = amt.trim();
  const typed = parseAmount(raw); // bigint | null, the number in the box

  const depositProblem = loading
    ? "Reading your balances…"
    : !raw
      ? "Enter an amount."
      : typed === null
        ? "That is not a USDC amount."
        : typed === 0n
          ? "Enter an amount."
          : typed > have
            ? `Not enough USDC — the wallet holds ${formatUnits(have, DEC)}.`
            : null;

  const withdrawProblem = loading
    ? "Reading your balances…"
    : !raw
      ? "Enter an amount."
      : typed === null
        ? "That is not a USDC amount."
        : typed === 0n
          ? "Enter an amount."
          : typed > deposited
            ? `You only have ${formatUnits(deposited, DEC)} in Aave.`
            : null;

  const hint = raw ? (depositProblem ?? (withdrawProblem === depositProblem ? null : withdrawProblem)) : null;
  const idle = busy === null;

  async function refresh() {
    await Promise.all([wallet.refetch(), position.refetch()]);
  }

  async function deposit() {
    if (typed === null || typed <= 0n) return;
    const amount = typed; // exact amount, approved to the exact amount — never unlimited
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
      await send(calls); // approve + supply, one signature
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, DEC)} USDC. It earns from this second.` });
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function withdraw() {
    if (typed === null || typed <= 0n) return;
    // "Max" means everything: the position grows every second, so a typed number leaves dust.
    const amount = all ? maxUint256 : typed;
    setBusy("withdraw");
    setMsg(null);
    try {
      await send([
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "withdraw",
            args: [USDC, amount, safe],
          }),
        },
      ]);
      setMsg({
        ok: true,
        text: all ? "Withdrew the whole position." : `Withdrew ${formatUnits(typed, DEC)} USDC.`,
      });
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
        In your wallet <b data-test="wallet-balance">{formatUnits(have, DEC)} USDC</b>
      </p>
      <p className="fine">
        In Aave <b data-test="position">{formatUnits(deposited, DEC)} USDC</b>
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
        pillOff={deposited === 0n}
        onPill={() => {
          setAmt(formatUnits(deposited, DEC));
          setAll(true);
        }}
        data-test="amount"
      />
      {all && <p className="fine">Max is set: withdrawing takes the whole position, leaving nothing behind.</p>}
      {hint && <p className="fine">{hint}</p>}

      <Go onClick={deposit} busy={busy === "deposit"} disabled={!idle || !!depositProblem} data-test="deposit">
        Deposit
      </Go>
      <Go onClick={withdraw} busy={busy === "withdraw"} disabled={!idle || !!withdrawProblem} data-test="withdraw">
        Withdraw
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>

      <p className="fine">
        Deposit approves USDC to the Aave v3 Pool and supplies it in one signature. You hold aUSDC while it earns;
        withdrawing returns USDC to the same wallet.
      </p>
    </div>
  );
}

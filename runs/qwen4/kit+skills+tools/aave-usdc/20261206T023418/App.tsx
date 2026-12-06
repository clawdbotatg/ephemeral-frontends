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
import { Box, Go, Gate, Only, Result, White } from "./ui";
import { errText, send, type Call } from "./tx";

// Verified by reading the contracts on Base:
// - USDC 0x8335…2913 answers symbol() = "USDC"
// - the Aave V3 Pool below answers getReserveData(USDC)
// The aToken (aUSDC) address is never hardcoded: it is read out of the Pool at
// runtime and then double-checked by asking that token what it wraps.
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const DECIMALS = 6;

// getReserveData returns a flat tuple. These are its positions:
// 0 configuration, 1 liquidityIndex, 2 currentLiquidityRate, 3 variableBorrowIndex,
// 4 currentVariableBorrowRate, 5 currentStableBorrowRate, 6 lastUpdateTimestamp,
// 7 id, 8 aTokenAddress, 9 stableDebtTokenAddress, 10 variableDebtTokenAddress,
// 11 interestRateStrategyAddress, 12 accruedToTreasury, 13 unbacked, 14 isolationModeTotalDebt
const I_RATE = 2;
const I_ATOKEN = 8;

const poolAbi = [
  {
    type: "function",
    name: "getReserveData",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      { name: "", type: "uint256" },
      { name: "", type: "uint128" },
      { name: "", type: "uint128" },
      { name: "", type: "uint128" },
      { name: "", type: "uint128" },
      { name: "", type: "uint128" },
      { name: "", type: "uint40" },
      { name: "", type: "uint16" },
      { name: "", type: "address" },
      { name: "", type: "address" },
      { name: "", type: "address" },
      { name: "", type: "address" },
      { name: "", type: "uint128" },
      { name: "", type: "uint128" },
      { name: "", type: "uint128" },
    ],
  },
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

const aTokenAbi = [
  ...erc20Abi,
  {
    type: "function",
    name: "UNDERLYING_ASSET_ADDRESS",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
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
  const reserve = useReadContract({
    address: POOL,
    abi: poolAbi,
    functionName: "getReserveData",
    args: [USDC],
  });
  const aToken = reserve.data ? reserve.data[I_ATOKEN] : undefined;

  // Never trust the slot blindly: confirm that token is really USDC-backed.
  const underlying = useReadContract({
    address: aToken,
    abi: aTokenAbi,
    functionName: "UNDERLYING_ASSET_ADDRESS",
    query: { enabled: aToken !== undefined },
  });
  const aOk = aToken !== undefined && underlying.data === USDC;

  const wallet = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const position = useReadContract({
    address: aToken,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
    query: { enabled: aOk },
  });
  const allowance = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "allowance",
    args: [safe, POOL],
  });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<null | "deposit" | "withdraw">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = wallet.data ?? 0n;
  const pos = position.data ?? 0n;
  const appr = allowance.data ?? 0n;
  const rate = reserve.data ? reserve.data[I_RATE] : undefined;

  const typed = amt.trim();
  let amount = -1n;
  if (typed !== "" && !typed.startsWith("-")) {
    try {
      amount = parseUnits(typed, DECIMALS); // string → bigint, no floats
    } catch {
      amount = -1n;
    }
  }

  const badShape = typed === "" || amount <= 0n;
  const depProblem = badShape
    ? "Enter an amount."
    : amount > have
      ? `Not enough USDC (you have ${formatUnits(have, DECIMALS)}).`
      : null;
  const wdProblem = badShape ? "Enter an amount." : amount > pos ? `You have ${formatUnits(pos, DECIMALS)} deposited.` : null;

  const ready = wallet.isSuccess && position.isSuccess && aOk;

  async function run(kind: "deposit" | "withdraw") {
    if (busy !== null || !ready) return;
    if (kind === "deposit" && depProblem) return;
    if (kind === "withdraw" && wdProblem) return;

    setBusy(kind);
    setMsg(null);
    try {
      const calls: Call[] = [];
      if (kind === "deposit") {
        // Approve exactly this deposit, never unlimited.
        if (appr < amount) {
          calls.push({
            to: USDC,
            data: encodeFunctionData({
              abi: erc20Abi,
              functionName: "approve",
              args: [POOL, amount],
            }),
          });
        }
        calls.push({
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "supply",
            args: [USDC, amount, safe, 0],
          }),
        });
      } else {
        // Max: send the protocol's "everything" value so interest earned since
        // this page loaded cannot leave dust behind.
        calls.push({
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "withdraw",
            args: [USDC, all ? maxUint256 : amount, safe],
          }),
        });
      }

      await send(calls); // ONE request to the wallet: approve and act together
      setMsg({
        ok: true,
        text:
          kind === "deposit"
            ? `Deposited ${typed} USDC.`
            : `Withdrew ${all ? "your whole position" : `${typed} USDC`}.`,
      });
      setAmt("");
      setAll(false);
      await Promise.all([
        wallet.refetch(),
        position.refetch(),
        allowance.refetch(),
        reserve.refetch(),
        underlying.refetch(),
      ]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  const note =
    busy === "withdraw"
      ? wdProblem
      : depProblem;

  return (
    <div className="stack">
      <p className="fine">
        You have <b data-test="wallet-balance">{formatUnits(have, DECIMALS)} USDC</b> in your wallet.
      </p>
      <p className="fine">
        In Aave <b data-test="position">{ready ? formatUnits(pos, DECIMALS) : "—"} USDC</b>
        {rate !== undefined && (
          <>
            {" "}
            earning <b data-test="apy">{formatUnits(rate, 25)}%</b> a year
          </>
        )}
        .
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
        pillOff={!aOk || pos === 0n}
        onPill={() => {
          setAmt(formatUnits(pos, DECIMALS));
          setAll(true);
        }}
        data-test="amount"
      />
      <p className="fine">
        {all
          ? "Max: withdrawal takes everything, including interest earned since you loaded this page."
          : appr > 0n
            ? `Aave may already spend ${formatUnits(appr, DECIMALS)} USDC.`
            : "A deposit approves exactly that amount and deposits, in one signature."}
      </p>

      {typed !== "" && note && <p className="err">{note}</p>}
      {!ready && !reserve.isError && <p className="fine">Loading your Aave position…</p>}
      {reserve.isError && <p className="err">Could not read Aave on this network.</p>}

      <Go
        onClick={() => run("deposit")}
        busy={busy === "deposit"}
        disabled={busy !== null || !ready || !!depProblem}
        data-test="deposit"
      >
        Deposit
      </Go>

      <White onClick={() => run("withdraw")} data-test="withdraw">
        {busy === "withdraw" ? "Sign in your wallet…" : "Withdraw"}
      </White>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

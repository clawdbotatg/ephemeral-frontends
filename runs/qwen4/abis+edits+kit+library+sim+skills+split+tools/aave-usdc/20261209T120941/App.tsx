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

// Base (8453)
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aUSDC, the position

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
  {
    type: "function",
    name: "getReserveData",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      {
        name: "data",
        type: "tuple",
        internalType: "struct ReserveData",
        components: [
          { name: "configuration", type: "uint256" },
          { name: "liquidityIndex", type: "uint128" },
          { name: "currentLiquidityRate", type: "uint128" },
          { name: "variableBorrowRate", type: "uint128" },
          { name: "averageStableBorrowRate", type: "uint128" },
          { name: "stableDebtLastUpdateTimestamp", type: "uint40" },
          { name: "lastUpdateTimestamp", type: "uint40" },
          { name: "usageAsCollateral", type: "uint16" },
          { name: "aTokenAddress", type: "address" },
          { name: "variableDebtTokenAddress", type: "address" },
          { name: "stableDebtTokenAddress", type: "address" },
          { name: "interestRateStrategyAddress", type: "address" },
          { name: "unbacked", type: "uint128" },
          { name: "accruedToTreasuryScaled", type: "uint128" },
          { name: "totalAToken", type: "uint128" },
        ],
      },
    ],
  },
] as const;

export default function App() {
  return (
    <Gate title="Earn USDC">
      {({ address, chainId }) =>
        chainId === 8453 ? <Main safe={address} /> : <Only app="Earn USDC" nets={[8453]} />
      }
    </Gate>
  );
}

/** "1,234.56" style display for a 6-decimal USDC amount, from the raw bigint. */
function usdc(v: bigint) {
  return formatUnits(v, 6); // e.g. "1.5", "0.999999" — never a float on the way in or out
}

function dollars(v: bigint) {
  const n = Number(formatUnits(v, 6));
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function Main({ safe }: { safe: Address }) {
  const wallet = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
    query: { refetchInterval: 15_000 },
  });

  const pos = useReadContract({
    address: AUSDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
    query: { refetchInterval: 15_000 },
  });

  const reserve = useReadContract({
    address: POOL,
    abi: poolAbi,
    functionName: "getReserveData",
    args: [USDC],
  });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false); // "Max" pressed: withdraw the whole position
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = wallet.data ?? 0n;
  const deposited = pos.data ?? 0n;

  const rate = reserve.data?.currentLiquidityRate;
  const apy = rate && rate > 0n ? `${(Number(rate) / 1e27 * 100).toFixed(2)}%` : "—";

  let amount = 0n;
  let parseError: string | null = null;
  if (amt.trim() !== "") {
    if (!/^\d+(\.\d+)?$/.test(amt.trim())) {
      parseError = "Enter a number, like 1.5.";
    } else {
      try {
        amount = parseUnits(amt.trim(), 6);
      } catch {
        parseError = "At most 6 decimals.";
      }
    }
  }
  if (amt.trim() !== "" && !parseError && amount === 0n) parseError = "Enter an amount above 0.";

  const depositProblem =
    parseError ??
    (amount > have ? `Not enough USDC. You have ${usdc(have)}.` : null);
  const withdrawProblem =
    parseError ??
    (!all && amount > deposited ? `You only have ${usdc(deposited)} in Aave.` : null);

  function refresh() {
    void wallet.refetch();
    void pos.refetch();
  }

  async function deposit() {
    if (depositProblem || busy) return;
    setBusy("deposit");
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
      await send(calls); // one request to the wallet
      setMsg({ ok: true, text: `Deposited ${amt.trim()} USDC.` });
      setAmt("");
      setAll(false);
      refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function withdraw() {
    if (withdrawProblem || busy) return;
    setBusy("withdraw");
    setMsg(null);
    try {
      // A typed amount equal to the position leaves dust (it grows every second),
      // so a "withdraw all" is sent as maxUint256, which takes exactly everything.
      const takeAll = all || amount === deposited;
      const calls: Call[] = [
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "withdraw",
            args: [USDC, takeAll ? maxUint256 : amount, safe],
          }),
        },
      ];
      await send(calls);
      setMsg({ ok: true, text: takeAll ? `Withdrew the whole position.` : `Withdrew ${amt.trim()} USDC.` });
      setAmt("");
      setAll(false);
      refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <h2>Your USDC</h2>
      <p className="fine">
        In the wallet: <b data-test="wallet-balance">{usdc(have)} USDC</b> · ≈ {dollars(have)}
      </p>
      <p className="fine">
        In Aave: <b data-test="position">{usdc(deposited)} USDC</b> · ≈ {dollars(deposited)}
      </p>
      <p className="fine">
        Supply APY: <b data-test="apy">{apy}</b> — it grows every second.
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
          setAmt(usdc(deposited));
          setAll(true);
        }}
        pillOff={deposited === 0n}
        data-test="amount"
      />
      {all && deposited > 0n && (
        <p className="fine">Max = your whole Aave position. Withdrawing it takes everything.</p>
      )}

      <Go onClick={deposit} busy={busy === "deposit"} disabled={!!depositProblem} data-test="deposit">
        Deposit
      </Go>
      <Go
        onClick={withdraw}
        busy={busy === "withdraw"}
        disabled={!!withdrawProblem}
        data-test="withdraw"
      >
        Withdraw
      </Go>

      {(amt !== "" || deposited > 0n) && (parseError || depositProblem || withdrawProblem) && (
        <p className="err">{parseError ?? depositProblem ?? withdrawProblem}</p>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

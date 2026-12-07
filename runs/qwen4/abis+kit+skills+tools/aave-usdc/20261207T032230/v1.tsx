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

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base native USDC, 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave V3 Pool, Base
const A_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aUSDC, aToken for USDC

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
    <Gate title="Earn USDC on Aave">
      {({ address, chainId }) =>
        chainId === 8453 ? <Earn safe={address} /> : <Only app="Earn USDC on Aave" nets={[8453]} />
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
    address: A_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false); // Max fills from the Aave position; withdraw everything
  const [busy, setBusy] = useState<null | "deposit" | "withdraw">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = walletBal.data ?? 0n;
  const pos = position.data ?? 0n;

  let amount = 0n;
  try {
    amount = parseUnits(amt, 6);
  } catch {}

  const problemDeposit =
    amt === "" ? "Enter an amount." : amount <= 0n ? "Enter an amount." : amount > have ? "Not enough USDC in the wallet." : null;
  const problemWithdraw =
    amt === ""
      ? "Enter an amount."
      : !all && amount > pos
        ? "Not enough in Aave."
        : null;
  const disabled = !!busy || (!all && amt.trim() === "");

  async function doTx(kind: "deposit" | "withdraw") {
    setBusy(kind);
    setMsg(null);
    try {
      // Re-read right before sending so "Max" withdraws exactly what is there.
      const livePos = (await position.refetch()).data ?? 0n;
      const liveHave = (await walletBal.refetch()).data ?? 0n;

      if (kind === "deposit") {
        if (amount <= 0n || amount > liveHave) {
          setMsg({ ok: false, text: "Not enough USDC in the wallet." });
          return;
        }
        const calls: Call[] = [];
        if (amount !== maxUint256) {
          calls.push({
            to: USDC,
            data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, amount] }),
          });
        }
        calls.push({
          to: POOL,
          data: encodeFunctionData({ abi: poolAbi, functionName: "deposit", args: [USDC, amount, safe, 0] }),
        });
        await send(calls);
        setMsg({ ok: true, text: `Deposited ${amt} USDC. It will now earn interest.` });
      } else {
        const out = all ? livePos : amount;
        if (out <= 0n || out > livePos) {
          setMsg({ ok: false, text: "Not enough in Aave." });
          return;
        }
        await send([
          { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [USDC, out, safe] }) },
        ]);
        setMsg({ ok: true, text: all ? "Withdrew your whole position." : `Withdrew ${amt} USDC.` });
      }
      setAmt("");
      setAll(false);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      await Promise.all([walletBal.refetch(), position.refetch()]);
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        In your wallet: <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b> · In Aave:{" "}
        <b data-test="position">{formatUnits(pos, 6)} USDC</b>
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
      {amt !== "" && !all && (
        <>
          {problemDeposit && <p className="fine">{problemDeposit}</p>}
          {problemWithdraw && <p className="fine">{problemWithdraw}</p>}
        </>
      )}
      <div className="row" style={{ display: "flex", gap: 8 }}>
        <Go onClick={() => doTx("deposit")} busy={busy === "deposit"} disabled={!!problemDeposit} data-test="deposit">
          Deposit
        </Go>
        <Go
          onClick={() => doTx("withdraw")}
          busy={busy === "withdraw"}
          disabled={!!problemWithdraw || disabled}
          data-test="withdraw"
        >
          Withdraw
        </Go>
      </div>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

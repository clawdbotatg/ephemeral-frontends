import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseAbi,
  parseUnits,
  type Address,
} from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Net, Only, Result } from "./ui";
import { errText, send, type Call } from "./tx";

/*
  Aave V3 on Base (8453).

  RE-CHECK THESE ADDRESSES against Aave's own deployment list and the Base
  explorer before this moves real funds. A wrong address does not revert —
  it reads zero, or sends the USDC somewhere else. Nothing in the build fails.

  USDC is the native Circle issuance (6 decimals), not bridged USDbC.
*/
const BASE = 8453;
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave V3 Pool
const A_USDC: Address = "0x4e65fE43a93088C6774533e1Ea34ac10f49e9dCe"; // aUSDC
const DECIMALS = 6;

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to)",
]);

const aAbi = parseAbi([
  "function balanceOfUnderlying(address account) view returns (uint256)",
]);

export default function App() {
  return (
    <Gate title="Earn USDC on Aave">
      {({ address, chainId }) =>
        chainId === BASE ? (
          <Earn safe={address} chainId={chainId} />
        ) : (
          <Only app="Earn USDC on Aave" nets={[BASE]} />
        )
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
    address: A_USDC,
    abi: aAbi,
    functionName: "balanceOfUnderlying",
    args: [safe],
  });
  const allowance = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "allowance",
    args: [safe, POOL],
  });

  const have = wallet.data ?? 0n;
  const inAave = position.data ?? 0n;
  const approved = allowance.data ?? 0n;

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<null | "deposit" | "withdraw">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const typed = amt.trim();
  const amount = toUnits(typed, DECIMALS);

  const inputProblem =
    typed === ""
      ? "Enter an amount."
      : amount === null
        ? "Enter a number, up to 6 decimals."
        : amount === 0n
          ? "Enter more than zero."
          : null;

  const depositProblem =
    inputProblem ??
    (amount !== null && amount > have ? "Not enough USDC in your wallet." : null);

  const withdrawProblem =
    all && inAave === 0n
      ? "You have nothing in Aave yet."
      : (inputProblem ??
        (!all && amount !== null && amount > inAave
          ? "That is more than you have in Aave."
          : null));

  async function refresh() {
    await Promise.all([wallet.refetch(), position.refetch(), allowance.refetch()]);
  }

  async function deposit() {
    if (busy !== null || depositProblem !== null || amount === null) return;
    const value = amount;
    setBusy("deposit");
    setMsg(null);
    try {
      // One request to the wallet: approve the exact amount, then supply.
      const calls: Call[] = [];
      if (approved < value) {
        calls.push({
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [POOL, value],
          }),
        });
      }
      calls.push({
        to: POOL,
        data: encodeFunctionData({
          abi: poolAbi,
          functionName: "supply",
          args: [USDC, value, safe, 0],
        }),
      });
      await send(calls);
      setMsg({ ok: true, text: `Deposited ${typed} USDC. It starts earning right away.` });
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
    if (busy !== null || withdrawProblem !== null || amount === null) return;
    // Max means everything: send the pool a maximum, so the growing
    // position leaves no dust behind.
    const value = all ? maxUint256 : amount;
    setBusy("withdraw");
    setMsg(null);
    try {
      await send([
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "withdraw",
            args: [USDC, value, safe],
          }),
        },
      ]);
      setMsg({
        ok: true,
        text: all ? "Withdrew your whole Aave position." : `Withdrew ${typed} USDC.`,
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
      <Net chainId={chainId} />

      <div>
        <p className="fine">In your wallet</p>
        <p className="big">
          <b data-test="wallet-balance">{fmt(have)} USDC</b>
        </p>
        <p className="fine">≈ {usd(have)}</p>
      </div>

      <div>
        <p className="fine">In Aave, earning interest</p>
        <p className="big">
          <b data-test="position">{fmt(inAave)} USDC</b>
        </p>
        <p className="fine">≈ {usd(inAave)}</p>
      </div>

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
          setAmt(fmt(inAave));
          setAll(true);
        }}
        data-test="amount"
      />

      {typed !== "" && inputProblem && <p className="fine">{inputProblem}</p>}
      {amount !== null && amount > have && (
        <p className="fine">Your wallet holds {fmt(have)} USDC.</p>
      )}
      {!all && amount !== null && amount > inAave && (
        <p className="fine">You hold {fmt(inAave)} USDC in Aave.</p>
      )}

      <Go
        onClick={deposit}
        busy={busy === "deposit"}
        disabled={depositProblem !== null || busy !== null}
        data-test="deposit"
      >
        Deposit
      </Go>

      <Go
        onClick={withdraw}
        busy={busy === "withdraw"}
        disabled={withdrawProblem !== null || busy !== null}
        data-test="withdraw"
      >
        {all ? "Withdraw all" : "Withdraw"}
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>

      <p className="fine">
        {all
          ? "Max fills the box with your whole Aave position, and withdrawing it leaves nothing behind."
          : amount !== null && approved >= amount
            ? "The pool is already approved for this amount, so it is one call and one signature."
            : "Deposit approves the exact amount and supplies in the same signature — never unlimited."}
      </p>
      <p className="fine">Dollar figures assume 1 USDC = $1.00; no USD oracle is read.</p>
    </div>
  );
}

function fmt(v: bigint): string {
  return formatUnits(v, DECIMALS);
}

/** Typed string → base units, with no float ever touching the number. */
function toUnits(raw: string, decimals: number): bigint | null {
  let t = raw.trim();
  if (t === "") return null;
  if (t.startsWith(".")) t = `0${t}`;
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  try {
    return parseUnits(t, decimals);
  } catch {
    return null;
  }
}

/** Integer dollars and cents from 6-decimal base units. Display only. */
function usd(v: bigint): string {
  const whole = v / 10n ** 6n;
  const cents = (v / 10n ** 4n) % 100n;
  return `$${whole}.${cents.toString().padStart(2, "0")}`;
}

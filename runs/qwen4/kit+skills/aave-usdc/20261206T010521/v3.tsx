import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  getAddress,
  isAddress,
  maxUint256,
  parseAbi,
  parseUnits,
  type Address,
} from "viem";
import { useQuery } from "@tanstack/react-query";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Net, Only, Result } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

/*
  Aave V3 on Base (8453).

  RE-CHECK THESE ADDRESSES against Aave's own deployment list and the Base
  explorer before this moves real funds. A wrong address does not revert —
  it reads zero, or sends the USDC somewhere else, and nothing fails at
  build time. The aToken is re-read from the pool at runtime, so the
  constant below is only a fallback.

  USDC here is Circle's native Base issuance (6 decimals), not bridged USDbC.
  Addresses are written lowercase and pushed through getAddress() so the
  checksum is always valid.
*/
const BASE = 8453;
const USDC = getAddress("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
const POOL = getAddress("0xa238dd80c259a72e81d7e4664a9801593f98d1c5"); // Aave V3 Pool
const A_USDC = getAddress("0x4e65fe43a93088c6774533e1ea34ac10f49e9dce"); // aUSDC, fallback
const DECIMALS = 6;

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to)",
  "function getReserveData(address asset) view returns (tuple(uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))",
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

/** aTokenAddress is the 9th field of the pool's ReserveData struct. */
function aTokenAt(reserve: unknown): Address | null {
  if (!Array.isArray(reserve)) return null;
  const field: unknown = reserve[8];
  return typeof field === "string" && isAddress(field) ? getAddress(field) : null;
}

function Earn({ safe, chainId }: { safe: Address; chainId: number }) {
  const client = useClient();

  const wallet = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const allowance = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "allowance",
    args: [safe, POOL],
  });

  // One read needs another: ask the pool which aToken backs USDC, then read
  // the USDC that position is worth. A stale constant can no longer make the
  // position read 0 while funds are really there.
  const pos = useQuery({
    queryKey: ["aave-usdc-position", chainId, safe],
    queryFn: async () => {
      const candidates: (Address | null)[] = [];
      try {
        const reserve: unknown = await client.readContract({
          address: POOL,
          abi: poolAbi,
          functionName: "getReserveData",
          args: [USDC],
        });
        candidates.push(aTokenAt(reserve));
      } catch {
        // Pool did not answer for this shape; fall through to the constant.
      }
      candidates.push(A_USDC);
      for (const token of candidates) {
        if (!token) continue;
        try {
          const value: unknown = await client.readContract({
            address: token,
            abi: aAbi,
            functionName: "balanceOfUnderlying",
            args: [safe],
          });
          return { token, value: typeof value === "bigint" ? value : 0n };
        } catch {
          // Wrong aToken, or no balanceOfUnderlying: try the next candidate.
        }
      }
      return { token: null, value: 0n };
    },
  });

  const have = wallet.data ?? 0n;
  const posValue = pos.data?.value; // undefined while the first read lands
  const inAave = posValue ?? 0n;
  const approved = allowance.data ?? 0n;

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<null | "deposit" | "withdraw">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const typed = amt.trim().replace(/[,\s]/g, "");
  const amount = toUnits(typed, DECIMALS);

  const inputProblem =
    typed === ""
      ? "Enter an amount."
      : amount === null
        ? "Use a number, with up to 6 decimals."
        : amount === 0n
          ? "Enter more than zero."
          : null;

  const depositProblem =
    inputProblem ??
    (amount !== null && amount > have
      ? `Your wallet holds ${fmt(have)} USDC.`
      : null);

  const withdrawProblem =
    pos.isPending
      ? "Reading your Aave position…"
      : all && inAave === 0n
        ? "You have nothing in Aave yet."
        : (inputProblem ??
          (!all && amount !== null && amount > inAave
            ? `You hold ${fmt(inAave)} USDC in Aave.`
            : null));

  async function refresh() {
    await Promise.all([wallet.refetch(), allowance.refetch(), pos.refetch()]);
  }

  async function deposit() {
    if (busy !== null || depositProblem !== null || amount === null) return;
    const value = amount;
    setBusy("deposit");
    setMsg(null);
    try {
      // One request to the wallet, one signature: approve exactly this much
      // (only if the pool is not already approved for it), then supply.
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
      setMsg({ ok: true, text: `Deposited ${typed} USDC. It earns from this block.` });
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
    // Max means everything. The interest-bearing position grows every second,
    // so ask the pool for "the whole thing" instead of a number that can leave
    // dust behind.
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
        <p className="fine">USDC in your wallet</p>
        <p className="big">
          <b data-test="wallet-balance">{fmt(have)} USDC</b>
        </p>
        <p className="fine">≈ {usd(have)}</p>
      </div>

      <div>
        <p className="fine">USDC in Aave, earning interest</p>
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
        pillOff={inAave === 0n}
        data-test="amount"
      />

      {pos.isPending && <p className="fine">Reading your Aave position…</p>}
      {typed !== "" && inputProblem && <p className="fine">{inputProblem}</p>}
      {typed !== "" && amount !== null && amount > have && (
        <p className="fine">Your wallet holds {fmt(have)} USDC.</p>
      )}
      {!all && amount !== null && inAave > 0n && amount > inAave && (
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
        Withdraw
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>

      <p className="fine">
        {all
          ? "Max fills the box with your whole Aave position, and withdrawing it leaves nothing behind."
          : amount !== null && approved >= amount
            ? "The pool is already approved for this amount, so it is one call and one signature."
            : "Deposit approves the exact amount and supplies it in the same signature — never unlimited."}
      </p>
      <p className="fine">
        Dollar figures assume 1 USDC = $1.00; no USD price feed is read on Base.
      </p>
    </div>
  );
}

function fmt(v: bigint): string {
  return formatUnits(v, DECIMALS);
}

/** Typed string → base units. No float ever touches a number that goes on chain. */
function toUnits(raw: string, decimals: number): bigint | null {
  const t = raw.trim();
  if (t === "") return null;
  if (t.startsWith(".")) return parseOr(t.replace(/^/, "0"), decimals);
  return parseOr(t, decimals);
}

function parseOr(t: string, decimals: number): bigint | null {
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  try {
    return parseUnits(t, decimals);
  } catch {
    return null;
  }
}

/** Whole dollars and cents from 6-decimal base units. Display only. */
function usd(v: bigint): string {
  const whole = v / 10n ** 6n;
  const cents = (v / 10n ** 4n) % 100n;
  return `$${whole}.${cents.toString().padStart(2, "0")}`;
}

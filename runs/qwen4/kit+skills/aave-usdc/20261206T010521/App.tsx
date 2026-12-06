import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  getAddress,
  keccak256,
  maxUint256,
  parseAbi,
  parseUnits,
  toBytes,
  type Address,
  type Hex,
} from "viem";
import { useQuery } from "@tanstack/react-query";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Net, Only, Result } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

/*
  Aave V3 on Base (8453).

  RE-CHECK THESE ADDRESSES against Aave's own deployment list and the Base
  explorer before this moves real funds. A wrong address does not revert —
  it reads zero, or moves the USDC somewhere else, and nothing fails to build.

  The aToken is discovered from the pool at runtime; A_USDC is only a fallback.
  USDC here is Circle's native Base issuance (6 decimals), not bridged USDbC.
*/
const BASE = 8453;
const USDC = getAddress("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
const POOL = getAddress("0xa238dd80c259a72e81d7e4664a9801593f98d1c5"); // Aave V3 Pool
const A_USDC = getAddress("0x4e65fe43a93088c6774533e1ea34ac10f49e9dce"); // aUSDC, fallback
const DECIMALS = 6;

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to)",
]);

const aAbi = parseAbi(["function balanceOfUnderlying(address account) view returns (uint256)"]);

/* keccak256("getReserveData(address)")[:4] — read the aToken straight off the pool. */
const RESERVE_SELECTOR = keccak256(toBytes("getReserveData(address)")).slice(0, 10);

export default function App() {
  return (
    <Gate title="Earn USDC on Aave">
      {({ address, chainId }) =>
        chainId === BASE ? <Earn safe={address} chainId={chainId} /> : <Only app="Earn USDC on Aave" nets={[BASE]} />
      }
    </Gate>
  );
}

function asHex(v: unknown): Hex | null {
  if (typeof v === "string" && v.startsWith("0x")) return v as Hex;
  if (v && typeof v === "object" && "data" in v) {
    const d = (v as { data?: unknown }).data;
    if (typeof d === "string" && d.startsWith("0x")) return d as Hex;
  }
  return null;
}

/** getReserveData's aToken is the 5th 32-byte word of the returned struct. */
function sliceAToken(raw: Hex): Address | null {
  const body = raw.slice(2);
  if (body.length < 5 * 64) return null;
  const word = body.slice(4 * 64, 5 * 64);
  if (!/^0{24}[0-9a-fA-F]{40}$/.test(word)) return null;
  try {
    const token = getAddress(`0x${word.slice(24)}`);
    return token === "0x0000000000000000000000000000000000000000" ? null : token;
  } catch {
    return null;
  }
}

type Client = ReturnType<typeof useClient>;

/** USDC held in the position, in base units. null when the read truly failed. */
async function readPosition(client: Client, token: Address, safe: Address): Promise<bigint | null> {
  try {
    return await client.readContract({
      address: token,
      abi: aAbi,
      functionName: "balanceOfUnderlying",
      args: [safe],
    });
  } catch {
    try {
      return await client.readContract({
        address: token,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [safe],
      });
    } catch {
      return null;
    }
  }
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

  // Ask the pool which aToken backs USDC, then read what the position is
  // worth. Never trust a remembered aToken address to say how much you hold.
  const pos = useQuery({
    queryKey: ["aave-usdc-position", chainId, safe],
    queryFn: async () => {
      const candidates: Address[] = [];
      try {
        const data = `0x${RESERVE_SELECTOR.slice(2)}${safe.slice(2).toLowerCase().padStart(64, "0")}` as Hex;
        const raw = asHex(await client.call({ to: POOL, data }));
        const found = raw ? sliceAToken(raw) : null;
        if (found && found !== A_USDC) candidates.push(found);
      } catch {
        // Discovery unavailable; the fallback below is all we have.
      }
      candidates.push(A_USDC);

      for (const token of candidates) {
        const value = await readPosition(client, token, safe);
        if (value !== null) return { token, value };
      }
      return null;
    },
  });

  const have = wallet.data ?? 0n;
  const inAave = pos.data?.value ?? 0n;
  const approved = allowance.data ?? 0n;
  const failed = pos.data === null;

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
    (amount !== null && amount > have ? `Your wallet holds ${fmt(have)} USDC.` : null);

  const withdrawProblem =
    pos.isPending
      ? "Reading your Aave position…"
      : all && inAave === 0n
        ? "You have nothing in Aave yet."
        : (inputProblem ?? (!all && amount !== null && amount > inAave ? `You hold ${fmt(inAave)} USDC in Aave.` : null));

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
      // (only when the pool is not already approved for it), then supply.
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
    // Max means everything. The position grows every second, so ask the pool
    // for the whole thing rather than a number that would leave dust behind.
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
      setMsg({ ok: true, text: all ? "Withdrew your whole Aave position." : `Withdrew ${typed} USDC.` });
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
        {failed && <p className="fine">Could not read the position from Aave.</p>}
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
        {all ? "Withdraw everything" : "Withdraw"}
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
      <p className="fine">Dollar figures assume 1 USDC = $1.00; no USD price feed is read on Base.</p>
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
  if (!/^\d+(\.\d+)?$/.test(t.startsWith(".") ? `0${t}` : t)) return null;
  try {
    return parseUnits(t.startsWith(".") ? `0${t}` : t, decimals);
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

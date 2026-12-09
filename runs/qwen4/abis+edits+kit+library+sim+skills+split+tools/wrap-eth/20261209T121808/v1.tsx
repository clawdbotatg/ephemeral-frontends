import { useState } from "react";
import { encodeFunctionData, formatUnits, parseUnits } from "viem";
import { useBalance, useReadContract, erc20Abi, maxUint256 } from "wagmi";
import type { Address } from "viem";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

const WETH: Address = "0x4200000000000000000000000000000000000006"; // Base, 18 decimals

const wethAbi = [
  { type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "wad", type: "uint256" }], outputs: [] },
] as const;

export default function App() {
  return (
    <Gate title="Wrap">
      {({ address, chainId }) =>
        chainId === 8453 ? <Wrap safe={address} /> : <Only app="Wrap" nets={[8453]} />
      }
    </Gate>
  );
}

/** Trim trailing zeros: 1.5000 -> "1.5", 1.23456789 -> "1.2345" */
function eth(value: bigint) {
  const s = Number(formatUnits(value, 18)).toFixed(value === 0n ? 2 : 4);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}

function Wrap({ safe }: { safe: Address }) {
  const bal = useBalance({ address: safe });
  const weth = useReadContract({
    address: WETH,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState<"" | "wrap" | "unwrap">("");
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const ethBal = bal.data?.value ?? 0n;
  const wethBal = weth.data ?? 0n;

  const ok = /^\d+(\.\d+)?$/.test(amt.trim());
  let amount = 0n;
  if (ok) {
    try {
      amount = parseUnits(amt.trim(), 18);
    } catch {
      ok;
    }
  }
  const valid = /^\d+(\.\d+)?$/.test(amt.trim()) && amount > 0n;

  const tooMuchEth = valid && amount > ethBal;
  const tooMuchWeth = valid && amount > wethBal;
  const tight = valid && !tooMuchEth && ethBal - amount < 10n ** 15n; // < 0.001 ETH left for gas

  const problem = !amt.trim()
    ? null
    : !valid
    ? "Enter a valid amount."
    : busy === "wrap" || busy === "unwrap"
    ? null
    : busy
    ? null
    : tooMuchEth
    ? "Not enough ETH."
    : tooMuchWeth
    ? "Not enough WETH."
    : tight
    ? "Leave a little ETH for gas."
    : null;

  const canWrap = valid && !tooMuchEth && !tight && !busy;
  const canUnwrap = valid && !tooMuchWeth && !busy;

  async function doWrap() {
    setBusy("wrap");
    setMsg(null);
    try {
      await send([
        {
          to: WETH,
          data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }),
          value: amount,
        },
      ]);
      setMsg({ ok: true, text: `Wrapped ${amt.trim()} ETH into WETH.` });
      setAmt("");
      await Promise.all([bal.refetch(), weth.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function doUnwrap() {
    setBusy("unwrap");
    setMsg(null);
    try {
      await send([
        {
          to: WETH,
          data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [amount] }),
        },
      ]);
      setMsg({ ok: true, text: `Unwrapped ${amt.trim()} WETH into ETH.` });
      setAmt("");
      await Promise.all([bal.refetch(), weth.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="stack">
      <KV2 ethBal={ethBal} wethBal={wethBal} />

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={(e) => setAmt(e.target.value)}
        data-test="amount"
      />

      {problem && <p className="fine">{problem}</p>}

      <Go onClick={doWrap} busy={busy === "wrap"} disabled={!canWrap} data-test="wrap">
        Wrap
      </Go>

      <Go onClick={doUnwrap} busy={busy === "unwrap"} disabled={!canUnwrap} data-test="unwrap">
        Unwrap
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>

      <p className="fine">
        Wrapping sends ETH straight to the WETH contract. Unwrapping calls withdraw on WETH. No approval needed.
      </p>
    </div>
  );
}

function KV2({ ethBal, wethBal }: { ethBal: bigint; wethBal: bigint }) {
  return (
    <div className="stack">
      <p className="fine">
        <b data-test="eth-balance">{eth(ethBal)} ETH</b>
      </p>
      <p className="fine">
        <b data-test="weth-balance">{eth(wethBal)} WETH</b>
      </p>
    </div>
  );
}

void maxUint256;

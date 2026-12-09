import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

// WETH9 on Base — deposit() payable wraps ETH, withdraw(uint256) unwraps. 18 decimals.
const WETH: Address = "0x4200000000000000000000000000000000000006";

const wethAbi = [
  { type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "wad", type: "uint256" }], outputs: [] },
] as const;

/** wei → a readable string, up to 8 decimals, at least 4, no trailing noise. */
function fmtWei(v: bigint) {
  let s = formatUnits(v, 18);
  if (!s.includes(".")) return `${s}.0000`;
  s = s.replace(/0+$/, "");
  while (s.split(".")[1].length < 4) s += "0";
  return s;
}

export default function App() {
  return (
    <Gate title="Wrap ETH">
      {({ address, chainId }) =>
        chainId === 8453 ? <Wrap safe={address} /> : <Only app="Wrap ETH" nets={[8453]} />
      }
    </Gate>
  );
}

function Wrap({ safe }: { safe: Address }) {
  const eth = useBalance({ address: safe });
  const weth = useReadContract({ address: WETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState<null | "wrap" | "unwrap">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const ethBal = eth.data?.value ?? 0n;
  const wethBal = weth.data ?? 0n;

  // typed text → wei. Never floats: parseUnits on the raw string.
  const typed = amt.trim() !== "";
  let amount: bigint | null = null;
  if (typed) {
    try {
      const p = parseUnits(amt.trim(), 18);
      amount = p > 0n ? p : null;
    } catch {
      amount = null;
    }
  }

  const badInput = typed && amount === null;
  const tooMuchEth = amount !== null && amount > ethBal;
  const tooMuchWeth = amount !== null && amount > wethBal;
  const problem = badInput ? "Enter a number." : tooMuchEth ? "Not enough ETH in the wallet." : tooMuchWeth ? "Not enough WETH in the wallet." : null;

  const wrapOff = !amount || tooMuchEth;
  const unwrapOff = !amount || tooMuchWeth;
  const sending = busy !== null;

  async function doWrap() {
    if (wrapOff || sending || amount === null) return;
    setBusy("wrap");
    setMsg(null);
    try {
      await send([
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: amount },
      ]);
      setMsg({ ok: true, text: `Wrapped ${amt.trim()} ETH into WETH.` });
      setAmt("");
      await Promise.all([eth.refetch(), weth.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function doUnwrap() {
    if (unwrapOff || sending || amount === null) return;
    setBusy("unwrap");
    setMsg(null);
    try {
      await send([
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [amount] }) },
      ]);
      setMsg({ ok: true, text: `Unwrapped ${amt.trim()} WETH into ETH.` });
      setAmt("");
      await Promise.all([eth.refetch(), weth.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        <b data-test="eth-balance">{fmtWei(ethBal)} ETH</b> in the wallet
      </p>
      <p className="fine">
        <b data-test="weth-balance">{fmtWei(wethBal)} WETH</b> wrapped
      </p>

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        pill="Max"
        onPill={() => setAmt(fmtWei(ethBal))}
        data-test="amount"
      />

      {typed && problem && <p className="fine">{problem}</p>}
      {amount !== null && !tooMuchEth && ethBal - amount < 10n ** 14n && (
        <p className="fine">That leaves very little ETH for the network fee — the wallet may not cover it.</p>
      )}

      <Go onClick={doWrap} busy={busy === "wrap"} disabled={wrapOff || sending} data-test="wrap">
        Wrap
      </Go>
      <Go onClick={doUnwrap} busy={busy === "unwrap"} disabled={unwrapOff || sending} data-test="unwrap">
        Unwrap
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

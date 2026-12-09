import { useState } from "react";
import { encodeFunctionData, formatUnits, isAddress, maxUint256, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

const WETH: Address = "0x4200000000000000000000000000000000000006"; // WETH9 on Base, 18 decimals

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

function Wrap({ safe }: { safe: Address }) {
  const eth = useBalance({ address: safe });
  const weth = useReadContract({
    address: WETH,
    abi: [{ type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "who", type: "address" }], outputs: [{ type: "uint256" }] }] as const,
    functionName: "balanceOf",
    args: [safe],
  });
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const ethHave = eth.data?.value ?? 0n;
  const wethHave = weth.data ?? 0n;

  let amount = 0n;
  try {
    amount = parseUnits(amt, 18); // string → bigint, never a float
  } catch {}

  let wrapProblem: string | null = null;
  if (amt.trim() !== "" && amount <= 0n) wrapProblem = "Enter an amount.";
  else if (amount > ethHave) wrapProblem = "Not enough ETH.";

  let unwrapProblem: string | null = null;
  if (amt.trim() !== "" && amount <= 0n) unwrapProblem = "Enter an amount.";
  else if (amount > wethHave) unwrapProblem = "Not enough WETH.";

  async function run(mode: "wrap" | "unwrap") {
    setBusy(true);
    setMsg(null);
    try {
      const calls =
        mode === "wrap"
          ? [{ to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit", args: [] }), value: amount }]
          : [{ to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [amount] }) }];
      await send(calls);
      setMsg({ ok: true, text: mode === "wrap" ? `Wrapped ${amt} ETH into WETH.` : `Unwrapped ${amt} WETH into ETH.` });
      setAmt("");
      await Promise.all([eth.refetch(), weth.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const busyDisabled = busy;

  return (
    <div className="stack">
      <p className="fine">
        <b data-test="eth-balance">{formatUnits(ethHave, 18)} ETH</b>
      </p>
      <p className="fine">
        <b data-test="weth-balance">{formatUnits(wethHave, 18)} WETH</b>
      </p>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit={busy ? "ETH" : "ETH / WETH"}
        value={amt}
        onChange={e => {
          setAmt(e.target.value);
          setMsg(null);
        }}
        pill="Max"
        onPill={() => setAmt(formatUnits(ethHave, 18))}
        data-test="amount"
      />
      {amt.trim() !== "" && wrapProblem && <p className="err">{wrapProblem}</p>}
      <Go
        onClick={() => run("wrap")}
        busy={busy}
        disabled={!!wrapProblem || amt.trim() === "" || amount <= 0n || busyDisabled}
        data-test="wrap"
      >
        Wrap
      </Go>
      {amt.trim() !== "" && unwrapProblem && <p className="err">{unwrapProblem}</p>}
      <Go
        onClick={() => run("unwrap")}
        busy={busy}
        disabled={!!unwrapProblem || amt.trim() === "" || amount <= 0n || busyDisabled}
        data-test="unwrap"
      >
        Unwrap
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
      <p className="fine">
        Safe <b>{isAddress(safe) ? safe : "—"}</b>. Wrapping is a plain deposit to WETH; unwrapping is a withdraw. No approval needed.
      </p>
    </div>
  );
}

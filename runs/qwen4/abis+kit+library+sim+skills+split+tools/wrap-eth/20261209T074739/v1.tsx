import { useState } from "react";
import { encodeFunctionData, formatUnits, parseUnits, type Address } from "viem";
import { useBalance, useReadContract, erc20Abi } from "wagmi";
import { Box, Gate, Go, Only, Result, White } from "./ui";
import { errText, send } from "./tx";

const WETH: Address = "0x4200000000000000000000000000000000000006"; // Base

const wethAbi = [
  {
    type: "function",
    name: "deposit",
    stateMutability: "payable",
    inputs: [],
    outputs: [],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [{ name: "wad", type: "uint256" }],
    outputs: [],
  },
] as const;

export default function App() {
  return (
    <Gate title="Wrap ETH">
      {({ address, chainId }) =>
        chainId === 8453 ? (
          <Main safe={address} />
        ) : (
          <Only app="Wrap ETH" nets={[8453]} />
        )
      }
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const eth = useBalance({ address: safe });
  const weth = useReadContract({
    address: WETH,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState<"" | "wrap" | "unwrap">("");
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const ethHave = eth.data?.value ?? 0n;
  const wethHave = weth.data ?? 0n;

  // String → bigint, no floats. Reject anything that is not a plain decimal.
  let amount = 0n;
  let parseError: string | null = null;
  if (amt.trim() !== "") {
    if (!/^\d+(\.\d+)?$/.test(amt.trim())) {
      parseError = "Use a plain number, like 1.5.";
    } else {
      try {
        amount = parseUnits(amt.trim(), 18);
      } catch {
        parseError = "That amount is not valid.";
      }
    }
  }

  const entered = amt.trim() !== "";
  const problem =
    parseError ??
    (!entered
      ? "Enter an amount."
      : amount <= 0n
        ? "Enter an amount bigger than 0."
        : null);

  async function refresh() {
    await Promise.all([eth.refetch(), weth.refetch()]);
  }

  async function wrap() {
    setBusy("wrap");
    setMsg(null);
    try {
      await send([
        {
          to: WETH,
          value: amount,
          data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }),
        },
      ]);
      setMsg({ ok: true, text: `Wrapped ${amt.trim()} ETH into WETH.` });
      setAmt("");
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function unwrap() {
    setBusy("unwrap");
    setMsg(null);
    try {
      await send([
        {
          to: WETH,
          data: encodeFunctionData({
            abi: wethAbi,
            functionName: "withdraw",
            args: [amount],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Unwrapped ${amt.trim()} WETH into ETH.` });
      setAmt("");
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  const wrapProblem = problem ?? (amount > ethHave ? "Not enough ETH." : null);
  const unwrapProblem = problem ?? (amount > wethHave ? "Not enough WETH." : null);

  return (
    <div className="stack">
      <p className="fine">
        ETH <b data-test="eth-balance">{formatUnits(ethHave, 18)} ETH</b>
      </p>
      <p className="fine">
        WETH <b data-test="weth-balance">{formatUnits(wethHave, 18)} WETH</b>
      </p>

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        pill="Max"
        onPill={() => setAmt(formatUnits(ethHave, 18))}
        data-test="amount"
      />

      {entered && problem && <p className="fine">{problem}</p>}

      <Go
        onClick={wrap}
        busy={busy === "wrap"}
        disabled={!!wrapProblem || busy !== ""}
        data-test="wrap"
      >
        Wrap
      </Go>
      <White
        onClick={unwrap}
        data-test="unwrap"
        {...({ disabled: !!unwrapProblem || busy !== "" } as Record<string, unknown>)}
      >
        {busy === "unwrap" ? "Sign in your wallet…" : "Unwrap"}
      </White>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

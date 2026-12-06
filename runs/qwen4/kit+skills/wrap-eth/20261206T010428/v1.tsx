import { useState } from "react";
import { encodeFunctionData, formatUnits, isAddress, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { erc20Abi } from "viem";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

const WETH: Address = "0x4200000000000000000000000000000000000006"; // WETH on Base, 18 decimals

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
        chainId === 8453 ? <Wrap safe={address} /> : <Only app="Wrap ETH" nets={[8453]} />
      }
    </Gate>
  );
}

function Wrap({ safe }: { safe: Address }) {
  const eth = useBalance({ address: safe });
  const weth = useReadContract({
    address: WETH,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState<null | "wrap" | "unwrap">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const ethBal = eth.data?.value ?? 0n;
  const wethBal = weth.data ?? 0n;

  // String → bigint. No floats anywhere: the value typed is parsed exactly.
  const looksNumeric = /^\d*\.?\d*$/.test(amt) && amt !== "" && amt !== ".";
  let amount = 0n;
  if (looksNumeric) {
    try {
      amount = parseUnits(amt, 18);
    } catch {
      amount = 0n;
    }
  }

  const problem = !isAddress(safe)
    ? "Wallet address unavailable."
    : !looksNumeric
      ? "Enter a number, for example 1.5."
      : amount <= 0n
        ? "Enter an amount."
        : null;

  const wrapProblem = problem ?? (amount > ethBal ? "Not enough ETH." : null);
  const unwrapProblem = problem ?? (amount > wethBal ? "Not enough WETH." : null);

  const ethText = `${formatUnits(ethBal, 18)} ETH`;
  const wethText = `${formatUnits(wethBal, 18)} WETH`;

  async function go(kind: "wrap" | "unwrap") {
    setBusy(kind);
    setMsg(null);
    try {
      const calls =
        kind === "wrap"
          ? [
              {
                to: WETH,
                data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }),
                value: amount,
              } satisfies Call,
            ]
          : [
              {
                to: WETH,
                data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [amount] }),
              } satisfies Call,
            ];
      await send(calls);
      setMsg({ ok: true, text: kind === "wrap" ? `Wrapped ${amt} ETH into WETH.` : `Unwrapped ${amt} WETH into ETH.` });
      setAmt("");
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
      // Every read on the page refreshes after a transaction.
      await Promise.all([eth.refetch(), weth.refetch()]);
    }
  }

  return (
    <div className="stack">
      <h2>Wrap ETH on Base</h2>

      <KV2 eth={ethText} weth={wethText} />

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={(e) => setAmt(e.target.value)}
        pill="Max"
        onPill={() => setAmt(formatUnits(ethBal, 18))}
        data-test="amount"
      />

      <div className="row2">
        <Go onClick={() => go("wrap")} busy={busy === "wrap"} disabled={!!wrapProblem} data-test="wrap">
          Wrap
        </Go>
        <Go
          onClick={() => go("unwrap")}
          busy={busy === "unwrap"}
          disabled={!!unwrapProblem || busy === "wrap"}
          data-test="unwrap"
        >
          Unwrap
        </Go>
      </div>

      {amt !== "" && problem && <p className="fine">{problem}</p>}
      {!problem && wrapProblem && <p className="fine">{wrapProblem}</p>}
      {!problem && !wrapProblem && unwrapProblem && <p className="fine">Cannot unwrap: {unwrapProblem}</p>}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

type Call = { to: Address; data: `0x${string}`; value?: bigint };

function KV2({ eth, weth }: { eth: string; weth: string }) {
  return (
    <>
      <p className="fine">
        <b data-test="eth-balance">{eth}</b>
      </p>
      <p className="fine">
        <b data-test="weth-balance">{weth}</b>
      </p>
    </>
  );
}

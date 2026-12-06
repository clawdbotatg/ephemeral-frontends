import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result, White } from "./ui";
import { errText, send, type Call } from "./tx";

const WETH: Address = "0x4200000000000000000000000000000000000006"; // Base, 18 decimals

const wethAbi = [
  { inputs: [], name: "deposit", outputs: [], stateMutability: "payable", type: "function" },
  {
    inputs: [{ name: "wad", type: "uint256" }],
    name: "withdraw",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
] as const;

const NUMERIC = /^\d*(\.\d*)?$/;

/** Trim a 18-dec value to at most 6 decimals, string only — never a float. */
function coin(value: bigint): string {
  const s = formatUnits(value, 18);
  const [whole, frac] = s.split(".");
  if (!frac) return s;
  const cut = frac.slice(0, 6).replace(/0+$/, "");
  return cut ? `${whole}.${cut}` : whole;
}

export default function App() {
  return (
    <Gate title="Wrap ETH">
      {({ address, chainId }) =>
        chainId === 8453 ? <Main safe={address} /> : <Only app="Wrap ETH" nets={[8453]} />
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
  const [busy, setBusy] = useState<null | "wrap" | "unwrap">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const haveEth = eth.data?.value ?? 0n;
  const haveWeth = weth.data ?? 0n;

  // Whole coins in, bigint out. Floating point never touches an amount.
  const typed = amt.trim();
  const numeric = NUMERIC.test(typed);
  let amount = 0n;
  let parsed = false;
  if (typed && numeric) {
    try {
      amount = parseUnits(typed, 18);
      parsed = true;
    } catch {
      parsed = false;
    }
  }

  const badNumber = !typed
    ? "Enter an amount."
    : !numeric
      ? "Numbers only."
      : !parsed
        ? "At most 18 decimals."
        : amount === 0n
          ? "Enter more than zero."
          : null;

  const wrapProblem =
    badNumber ?? (amount > haveEth ? `Not enough ETH — you have ${coin(haveEth)} ETH.` : null);
  const unwrapProblem =
    badNumber ?? (amount > haveWeth ? `Not enough WETH — you have ${coin(haveWeth)} WETH.` : null);

  const canWrap = !wrapProblem && !busy;
  const canUnwrap = !unwrapProblem && !busy;

  async function act(kind: "wrap" | "unwrap") {
    const problem = kind === "wrap" ? wrapProblem : unwrapProblem;
    if (problem || busy) return;
    setBusy(kind);
    setMsg(null);
    try {
      const calls: Call[] =
        kind === "wrap"
          ? [{ to: WETH, data: "0x", value: amount }]
          : [
              {
                to: WETH,
                data: encodeFunctionData({
                  abi: wethAbi,
                  functionName: "withdraw",
                  args: [amount],
                }),
              },
            ];
      await send(calls); // one request to the wallet, resolved when it is on chain
      setMsg({
        ok: true,
        text:
          kind === "wrap"
            ? `Wrapped ${typed} ETH into WETH.`
            : `Unwrapped ${typed} WETH into ETH.`,
      });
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
        ETH balance <b data-test="eth-balance">{coin(haveEth)} ETH</b>
      </p>
      <p className="fine">
        WETH balance <b data-test="weth-balance">{coin(haveWeth)} WETH</b>
      </p>

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        pill="Max"
        onPill={() => setAmt(coin(haveEth))}
        data-test="amount"
      />

      {(typed || busy) && (wrapProblem || unwrapProblem) && (
        <p className="fine">{wrapProblem ?? unwrapProblem}</p>
      )}

      <Go onClick={() => act("wrap")} busy={busy === "wrap"} disabled={!canWrap} data-test="wrap">
        Wrap
      </Go>
      <White onClick={() => act("unwrap")} data-test="unwrap">
        {busy === "unwrap" ? "Sign in your wallet…" : "Unwrap"}
      </White>

      <p className="fine">Max fills your ETH balance. ETH and WETH swap 1:1.</p>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

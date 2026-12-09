import { useState } from "react";
import { formatUnits, isAddress, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0";

const wstAbi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "stEthPerToken",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "getWstETHByStETH",
    stateMutability: "view",
    inputs: [{ name: "_stETHAmount", type: "uint256" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

/** Parse a whole-coin string ("1.5") into wei. Pure string math, no floats. */
function parseEth(s: string): bigint | null {
  const t = s.trim();
  if (!t) return null;
  const m = /^(\d+)(?:\.(\d+))?$/.exec(t);
  if (!m) return null;
  const whole = m[1];
  const frac = m[2] ?? "";
  if (frac.length > 18) return null;
  try {
    return BigInt(whole + frac.padEnd(18, "0"));
  } catch {
    return null;
  }
}

export default function App() {
  return (
    <Gate title="Stake with Lido">
      {({ address, chainId }) =>
        chainId === 1 ? <Stake safe={address} /> : <Only app="Stake with Lido" nets={[1]} />
      }
    </Gate>
  );
}

function Stake({ safe }: { safe: Address }) {
  const eth = useBalance({ address: safe });
  const wst = useReadContract({ address: WSTETH, abi: wstAbi, functionName: "balanceOf", args: [safe] });
  const rate = useReadContract({ address: WSTETH, abi: wstAbi, functionName: "stEthPerToken" });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const amountWei = parseEth(amt) ?? 0n;
  const hasInput = amt.trim() !== "";

  const quote = useReadContract({
    address: WSTETH,
    abi: wstAbi,
    functionName: "getWstETHByStETH",
    args: [amountWei],
    query: { enabled: amountWei > 0n },
  });

  const have = eth.data?.value ?? 0n;
  const haveWst = wst.data ?? 0n;
  const r = rate.data ?? 0n;

  // Leave a little ETH behind so gas can be paid from the remainder.
  const gasBuffer = 100000000000000n; // 0.0001 ETH

  let problem: string | null = null;
  if (hasInput) {
    if (parseEth(amt) === null) problem = "Enter a valid ETH amount (up to 18 decimals).";
    else if (amountWei <= 0n) problem = "Enter an amount.";
    else if (amountWei > have) problem = "Not enough ETH in the wallet.";
    else if (amountWei + gasBuffer > have) problem = "Leave a little ETH for gas.";
  }

  const rateText = r > 0n ? Number(formatUnits(r, 18)).toFixed(4) : "…";

  async function stake() {
    if (!isAddress(safe)) return;
    setBusy(true);
    setMsg(null);
    try {
      // Plain ETH transfer to the wstETH contract: it stakes with Lido and
      // mints wstETH to the sender (the Safe) in one call. No approval needed.
      await send([{ to: WSTETH, data: "0x", value: amountWei }]);
      setMsg({ ok: true, text: `Staked ${amt.trim()} ETH — wstETH is on its way to your wallet.` });
      setAmt("");
      await Promise.all([eth.refetch(), wst.refetch(), rate.refetch(), quote.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        You have <b data-test="eth-balance">{formatUnits(have, 18)} ETH</b> and{" "}
        <b data-test="wsteth-balance">{formatUnits(haveWst, 18)} wstETH</b>
      </p>
      <p className="fine">
        1 wstETH is worth <b data-test="rate">{rateText} ETH</b> right now
      </p>

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => {
          setAmt(e.target.value);
          setMsg(null);
        }}
        data-test="amount"
      />

      <p className="fine">
        You will get{" "}
        <b data-test="receive">{quote.data !== undefined ? formatUnits(quote.data, 18) : "0"} wstETH</b>
      </p>

      {hasInput && problem && <p className="err">{problem}</p>}

      <Go onClick={stake} busy={busy} disabled={!!problem || !hasInput || amountWei <= 0n} data-test="stake">
        Stake
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

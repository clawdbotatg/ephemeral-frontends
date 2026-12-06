import { useState } from "react";
import { formatUnits, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Net, Only, Result } from "./ui";
import { errText, send } from "./tx";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0";

const wstAbi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "stEthPerToken",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "getWstETHByStETH",
    stateMutability: "view",
    inputs: [{ name: "_stETHAmount", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const WEI = 10n ** 18n;

/** whole string -> wei, no floats. undefined when it is not a plain number */
function toWei(s: string): bigint | undefined {
  let t = s.trim().replace(/,/g, "");
  if (t === "") return undefined;
  if (t.startsWith(".")) t = `0${t}`;
  if (t.endsWith(".")) t += "0";
  if (!/^\d+(\.\d+)?$/.test(t)) return undefined;
  try {
    return parseUnits(t, 18);
  } catch {
    return undefined;
  }
}

/** keep only `dp` decimals of a fixed-point string, drop trailing zeros */
function num(s: string, dp: number) {
  const [a, b = ""] = s.split(".");
  const out = dp > 0 ? `${a}.${(b + "0".repeat(dp)).slice(0, dp)}` : a;
  return out.includes(".") ? out.replace(/0+$/, "").replace(/\.$/, "") : out;
}

export default function App() {
  return (
    <Gate title="Lido stake">
      {({ address, chainId }) =>
        chainId === 1 ? <Stake safe={address} /> : <Only app="Lido stake" nets={[1]} />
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

  const raw = amt.trim();
  const amount = toWei(raw);

  // what the typed ETH mints, read from the contract (local math fills the gap while it loads)
  const conv = useReadContract({
    address: WSTETH,
    abi: wstAbi,
    functionName: "getWstETHByStETH",
    args: [amount ?? 0n],
    query: { enabled: amount !== undefined && amount > 0n },
  });

  const dec = eth.data?.decimals ?? 18;
  const haveEth = eth.data?.value ?? 0n;
  const haveWst = wst.data ?? 0n;
  const per = rate.data;

  const estimate =
    amount !== undefined && amount > 0n && per !== undefined && per > 0n ? (amount * WEI) / per : undefined;
  const receive = conv.data ?? estimate;

  let problem: string | null = null;
  if (raw === "") problem = "Enter an amount.";
  else if (amount === undefined) problem = "Use a number with at most 18 decimals.";
  else if (amount === 0n) problem = "Enter an amount.";
  else if (amount > haveEth) problem = "Not enough ETH in the wallet.";

  async function stake() {
    if (amount === undefined || amount <= 0n || amount > haveEth) return;
    setBusy(true);
    setMsg(null);
    try {
      // staking is one plain transfer of ETH to the wstETH contract
      await send([{ to: WSTETH, data: "0x", value: amount }]);
      const got = receive !== undefined ? `${num(formatUnits(receive, 18), 8)} wstETH` : "";
      setMsg({ ok: true, text: got ? `Staked ${raw} ETH, you got ${got}.` : `Staked ${raw} ETH.` });
      setAmt("");
      await Promise.all([eth.refetch(), wst.refetch(), rate.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <Net chainId={1} />

      <p className="fine">
        In the wallet <b data-test="eth-balance">{`${num(formatUnits(haveEth, dec), 18)} ETH`}</b>, already staked{" "}
        <b data-test="wsteth-balance">{`${num(formatUnits(haveWst, 18), 18)} wstETH`}</b>.
      </p>

      <p className="fine">
        1 wstETH is worth <b data-test="rate">{per !== undefined ? `${num(formatUnits(per, 18), 8)} ETH` : "…"}</b>{" "}
        right now.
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
        pill="Max"
        pillOff={haveEth === 0n}
        onPill={() => {
          setAmt(num(formatUnits(haveEth, dec), 18));
          setMsg(null);
        }}
        data-test="amount"
      />

      <p className="fine">
        You get{" "}
        <b data-test="receive">
          {receive !== undefined ? `${num(formatUnits(receive, 18), 8)} wstETH` : "0 wstETH"}
        </b>
        .
      </p>

      {raw !== "" && problem && <p className="err">{problem}</p>}

      <Go onClick={stake} busy={busy} disabled={!!problem} data-test="send">
        Stake
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

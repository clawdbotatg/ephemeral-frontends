import { useEffect, useState } from "react";
import { formatUnits, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import { Box, Gate, Go, Net, Only, Result } from "./ui";
import { errText, send } from "./tx";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // Ethereum, 18 decimals
const WEI = 10n ** 18n;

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

/** the string the user typed -> wei. No floating point anywhere. undefined when it is not a plain number */
function toWei(s: string): bigint | undefined {
  let t = s.trim().replace(/,/g, "");
  if (t.startsWith(".")) t = `0${t}`;
  if (t.endsWith(".")) t += "0";
  if (t === "" || !/^\d*(\.\d*)?$/.test(t)) return undefined;
  try {
    return parseUnits(t, 18);
  } catch {
    return undefined;
  }
}

/** fixed-point string with `dp` decimals shown, trailing zeros dropped */
function num(s: string, dp: number) {
  const [a, b = ""] = s.split(".");
  if (dp <= 0) return a;
  const padded = (b + "0".repeat(dp)).slice(0, dp);
  return `${a}.${padded}`.replace(/0+$/, "").replace(/\.$/, "");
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
  const qc = useQueryClient();

  const eth = useBalance({ address: safe });
  const wst = useReadContract({ address: WSTETH, abi: wstAbi, functionName: "balanceOf", args: [safe] });
  const rate = useReadContract({ address: WSTETH, abi: wstAbi, functionName: "stEthPerToken" });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [watching, setWatching] = useState(false);

  // Reads do not refresh themselves: settle the first reads, then watch closely after a transaction.
  useEffect(() => {
    const until = Date.now() + (watching ? 15000 : 6000);
    const tick = setInterval(() => {
      if (Date.now() > until) {
        clearInterval(tick);
        return;
      }
      void qc.invalidateQueries();
    }, 1500);
    return () => clearInterval(tick);
  }, [watching, qc]);

  const typed = amt.trim();
  const wei = toWei(amt);
  const haveEth = eth.data?.value ?? 0n;
  const haveWst = wst.data ?? 0n;
  const per = rate.data;

  const conv = useReadContract({
    address: WSTETH,
    abi: wstAbi,
    functionName: "getWstETHByStETH",
    args: [wei ?? 0n],
    query: { enabled: wei !== undefined && wei > 0n },
  });

  // local bigint math fills the gap while the read is in flight
  const estimate =
    wei !== undefined && wei > 0n && per !== undefined && per > 0n ? (wei * WEI) / per : undefined;
  const receive = conv.data ?? estimate;

  const problem =
    typed === ""
      ? "Enter an amount."
      : wei === undefined
        ? "Use a number with up to 18 decimals."
        : wei === 0n
          ? "Enter an amount."
          : eth.data !== undefined && wei > haveEth
            ? "Not enough ETH in the wallet."
            : null;

  async function refreshAll() {
    await Promise.allSettled([eth.refetch(), wst.refetch(), rate.refetch(), conv.refetch()]);
  }

  async function stake() {
    if (busy) return;
    if (wei === undefined || wei <= 0n) {
      setMsg({ ok: false, text: "Enter an amount." });
      return;
    }
    if (eth.data !== undefined && wei > haveEth) {
      setMsg({ ok: false, text: "Not enough ETH in the wallet." });
      return;
    }
    const got =
      receive !== undefined ? `${num(formatUnits(receive, 18), 8)} wstETH` : undefined;

    setBusy(true);
    setMsg(null);
    try {
      // staking is one plain transfer of ETH to the wstETH contract
      await send([{ to: WSTETH, data: "0x", value: wei }]);
    } catch (e) {
      setBusy(false);
      setMsg({ ok: false, text: errText(e) });
      return;
    }
    setWatching(true);
    setMsg({
      ok: true,
      text: `Staked ${typed} ETH${got ? ` — you got ${got}.` : "."} The wallet holds the wstETH.`,
    });
    await refreshAll();
    setBusy(false);
  }

  return (
    <div className="stack">
      <Net chainId={1} />

      <p className="fine">Stake ETH with Lido. The wallet sends the ETH straight to Lido and keeps the wstETH.</p>

      <p className="fine">
        In the wallet <b data-test="eth-balance">{`${num(formatUnits(haveEth, 18), 18)} ETH`}</b> and{" "}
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
          setAmt(num(formatUnits(haveEth, 18), 18));
          setMsg(null);
        }}
        data-test="amount"
      />

      <p className="fine">
        You get{" "}
        <b data-test="receive">{`${num(formatUnits(receive ?? 0n, 18), 8)} wstETH`}</b> for {typed === "" ? "—" : typed} ETH.
      </p>

      {typed !== "" && problem && <p className="err">{problem}</p>}

      <Go onClick={stake} busy={busy} disabled={!!problem} data-test="stake">
        Stake
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

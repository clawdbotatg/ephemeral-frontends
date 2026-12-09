import { useState } from "react";
import { erc20Abi, formatUnits, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // wstETH, 18 decimals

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
  const wst = useReadContract({
    address: WSTETH,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const rate = useReadContract({
    address: WSTETH,
    abi: [
      {
        name: "stEthPerToken",
        type: "function",
        stateMutability: "view",
        inputs: [],
        outputs: [{ name: "", type: "uint256" }],
      },
      {
        name: "getWstETHByStETH",
        type: "function",
        stateMutability: "view",
        inputs: [{ name: "stETHAmount", type: "uint256" }],
        outputs: [{ name: "", type: "uint256" }],
      },
    ],
    functionName: "stEthPerToken",
  });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const ethBal = eth.data?.value ?? 0n;
  const wstBal = wst.data ?? 0n;
  const rateVal = rate.data ?? 0n;

  // typed amount → wei, never touching floats
  let amount = 0n;
  let badAmount = false;
  try {
    if (amt.trim() !== "") amount = parseUnits(amt.trim(), 18);
  } catch {
    badAmount = true;
  }

  // wstETH the typed amount gives, read live from wstETH
  const preview = useReadContract({
    address: WSTETH,
    abi: [
      {
        name: "getWstETHByStETH",
        type: "function",
        stateMutability: "view",
        inputs: [{ name: "stETHAmount", type: "uint256" }],
        outputs: [{ name: "", type: "uint256" }],
      },
    ],
    functionName: "getWstETHByStETH",
    args: [amount],
    query: { enabled: amount > 0n && !badAmount },
  });
  const receive = preview.data ?? 0n;

  const problem =
    badAmount
      ? "Enter a number."
      : amount <= 0n
        ? "Enter an amount."
        : amount > ethBal
          ? "Not enough ETH."
          : null;

  async function stake() {
    setBusy(true);
    setMsg(null);
    try {
      // Plain ETH transfer to the wstETH contract stakes and mints wstETH to the sender.
      await send([{ to: WSTETH, data: "0x", value: amount }]);
      setMsg({ ok: true, text: `Staked ${amt} ETH, got ${formatUnits(receive, 18, { padStart: 0 })} wstETH.` });
      setAmt("");
      setAll(false);
      await Promise.all([eth.refetch(), wst.refetch(), rate.refetch(), preview.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  function refill() {
    setAll(true);
    void Promise.all([eth.refetch(), wst.refetch(), rate.refetch()]).then(() =>
      setAmt(formatUnits(eth.data?.value ?? 0n, 18))
    );
  }

  return (
    <div className="stack">
      <h2>Lido</h2>
      <p className="fine">
        <b data-test="eth-balance">{formatUnits(ethBal, 18, { padStart: 0 })} ETH</b> in this wallet
      </p>
      <p className="fine">
        <b data-test="wsteth-balance">{formatUnits(wstBal, 18, { padStart: 0 })} wstETH</b> staked
      </p>
      <p className="fine">
        1 wstETH ={" "}
        <b data-test="rate">
          {rateVal > 0n ? `${formatUnits(rateVal, 18, { padStart: 0, ...({ groupSize: 3 } as object) })}` : "—"} ETH
        </b>
      </p>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => {
          setAmt(e.target.value);
          setAll(false);
        }}
        pill="Max"
        onPill={refill}
        pillOff={!all}
        data-test="amount"
      />
      <p className="fine">
        You get{" "}
        <b data-test="receive">
          {amount > 0n && !badAmount ? `${formatUnits(receive, 18, { padStart: 0 })}` : "—"} wstETH
        </b>
      </p>
      {(amt || amount > 0n) && problem && <p className="fine">{problem}</p>}
      <Go onClick={stake} busy={busy} disabled={!!problem} data-test="stake">
        Stake
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

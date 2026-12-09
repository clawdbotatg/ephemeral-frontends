import { useState } from "react";
import { erc20Abi, formatUnits, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Gate, Go, Only, Result, Box } from "./ui";
import { errText, send } from "./tx";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // Lido wstETH, mainnet, 18 decimals

const wstAbi = [
  {
    name: "stEthPerToken",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
] as const;

// keep a small reserve so the gas of the staking call always fits
const RESERVE = 10n ** 15n; // 0.001 ETH

export default function App() {
  return (
    <Gate title="Lido Stake">
      {({ address, chainId }) =>
        chainId === 1 ? <Stake safe={address} /> : <Only app="Lido Stake" nets={[1]} />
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
  const rate = useReadContract({ address: WSTETH, abi: wstAbi, functionName: "stEthPerToken" });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const bal = eth.data?.value ?? 0n;
  const maxAmt = bal > RESERVE ? bal - RESERVE : 0n;

  // typed string -> wei, all bigint math, never floats
  let typed = 0n;
  let parseFailed = false;
  if (amt.trim() !== "") {
    try {
      typed = parseUnits(amt.trim(), 18);
    } catch {
      parseFailed = true;
    }
  }
  const amount = all ? maxAmt : typed;

  let problem: string | null = null;
  if (parseFailed) problem = "Enter a valid number.";
  else if (amt.trim() === "" && !all) problem = "Enter an amount.";
  else if (amount <= 0n) problem = "Enter an amount.";
  else if (amount > bal) problem = "Not enough ETH.";
  else if (amount >= bal) problem = "Leave a little ETH for gas.";

  // wstETH received = wei * 1e18 / rate, in bigint (matches getWstETHByStETH)
  const r = rate.data ?? 0n;
  const received = amount > 0n && r > 0n ? (amount * 10n ** 18n) / r : 0n;

  async function stake() {
    setBusy(true);
    setMsg(null);
    try {
      // staking = sending ETH to the wstETH contract; no approve needed
      await send([{ to: WSTETH, data: "0x", value: amount }]);
      setMsg({ ok: true, text: `Staked ${formatUnits(amount, 18)} ETH.` });
      setAmt("");
      setAll(false);
      await Promise.all([eth.refetch(), wst.refetch(), rate.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <h2>Stake ETH with Lido</h2>
      <p className="fine">
        You have <b data-test="eth-balance">{formatUnits(bal, 18)} ETH</b>
      </p>
      <p className="fine">
        wstETH balance <b data-test="wsteth-balance">{formatUnits(wst.data ?? 0n, 18)} wstETH</b>
      </p>
      <p className="fine">
        Rate{" "}
        <b data-test="rate">
          {r > 0n ? Number(formatUnits(r, 18)).toFixed(4) : "…"} ETH per 1 wstETH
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
        pillOff={maxAmt === 0n}
        onPill={() => {
          setAmt(formatUnits(maxAmt, 18));
          setAll(true);
        }}
        data-test="amount"
      />
      <p className="fine">
        You receive <b data-test="receive">{amount > 0n && r > 0n ? formatUnits(received, 18) : "0"} wstETH</b>
      </p>
      {problem && (amt.trim() !== "" || all) && <p className="err">{problem}</p>}
      <Go onClick={stake} busy={busy} disabled={!!problem} data-test="stake">
        Stake
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

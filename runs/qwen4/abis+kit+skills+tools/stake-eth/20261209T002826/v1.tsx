import { useState } from "react";
import {
  encodeFunctionData,
  formatUnits,
  maxUint128,
  parseUnits,
  type Address,
} from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

// Ethereum mainnet (chain 1)
const STETH: Address = "0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84"; // Lido stETH (proxy)
const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // wstETH
const ZERO: Address = "0x0000000000000000000000000000000000000000";

const stETHAbi = [
  {
    type: "function",
    name: "submit",
    stateMutability: "payable",
    inputs: [{ name: "_referral", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "getSharesByPooledEth",
    stateMutability: "view",
    inputs: [{ name: "_ethAmount", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const wstETHAbi = [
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

// "1234.567890" style from a base-unit bigint, no floats
function fmt(value: bigint, decimals = 18, shown = 6): string {
  const s = formatUnits(value, decimals);
  const [int, frac = ""] = s.split(".");
  return frac ? `${int}.${frac.slice(0, shown)}` : int;
}

export default function App() {
  return (
    <Gate title="Lido stake">
      {({ address, chainId }) =>
        chainId === 1 ? (
          <Stake safe={address} />
        ) : (
          <Only app="Lido stake" nets={[1]} />
        )
      }
    </Gate>
  );
}

function Stake({ safe }: { safe: Address }) {
  const eth = useBalance({ address: safe });
  const wst = useReadContract({
    address: WSTETH,
    abi: wstETHAbi,
    functionName: "balanceOf",
    args: [safe],
  });
  const rate = useReadContract({
    address: WSTETH,
    abi: wstETHAbi,
    functionName: "stEthPerToken",
  });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  // string → bigint, no floats. maxUint128 guards garbage input.
  let amount = 0n;
  try {
    if (amt.trim()) amount = parseUnits(amt.trim(), 18, maxUint128);
  } catch {
    amount = -1n;
  }

  const ethHave = eth.data?.value ?? 0n;
  const wstHave = wst.data ?? 0n;
  const r = rate.data;

  // preview: typed ETH → wstETH, read on chain
  const preview = useReadContract({
    address: WSTETH,
    abi: wstETHAbi,
    functionName: "getWstETHByStETH",
    args: [amount > 0n ? amount : 0n],
    query: { enabled: amount > 0n },
  });

  let problem: string | null = null;
  if (amt.trim() && amount <= 0n) problem = "Enter an amount.";
  else if (amount > 0n && amount > ethHave) problem = "Not enough ETH.";

  async function stake() {
    setBusy(true);
    setMsg(null);
    try {
      // One request to the wallet: plain ETH straight into Lido's submit.
      await send([
        {
          to: STETH,
          data: encodeFunctionData({
            abi: stETHAbi,
            functionName: "submit",
            args: [ZERO],
          }),
          value: amount,
        },
      ]);
      setMsg({ ok: true, text: `Staked ${amt} ETH — wstETH should appear shortly.` });
      setAmt("");
      setAll(false);
      // refresh every number on the page
      await Promise.all([eth.refetch(), wst.refetch(), rate.refetch(), preview.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        ETH balance <b data-test="eth-balance">{fmt(ethHave)} ETH</b>
      </p>
      <p className="fine">
        wstETH balance <b data-test="wsteth-balance">{fmt(wstHave)} wstETH</b>
      </p>
      <p className="fine">
        Rate{" "}
        <b data-test="rate">
          {r === undefined ? "…" : `${fmt(r)} ETH per wstETH`}
        </b>
      </p>

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={(e) => {
          setAmt(e.target.value);
          setAll(false);
        }}
        pill="Max"
        pillOff={all}
        onPill={() => {
          setAmt(fmt(ethHave, 18, 6));
          setAll(true);
        }}
        data-test="amount"
      />

      {amt.trim() && (
        <p className="fine">
          You receive{" "}
          <b data-test="receive">
            {amount > 0n && preview.data !== undefined ? `${fmt(preview.data)} wstETH` : "…"}
          </b>
        </p>
      )}

      {problem && <p className="err">{problem}</p>}

      <Go onClick={stake} busy={busy} disabled={!!problem || amount <= 0n} data-test="stake">
        Stake
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

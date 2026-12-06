import { useState } from "react";
import { erc20Abi, formatEther, parseAbi, parseEther, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // Ethereum, 18 decimals
const wstAbi = parseAbi([
  "function stEthPerToken() view returns (uint256)",
  "function getWstETHByStETH(uint256 eth) view returns (uint256)",
]);

type Msg = { ok: boolean; text?: string } | null;

export default function App() {
  return (
    <Gate title="Stake ETH">
      {({ address, chainId }) => (chainId === 1 ? <Main safe={address} /> : <Only app="Stake ETH" nets={[1]} />)}
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  let amount = 0n;
  try {
    amount = parseEther(amt.trim());
  } catch {}
  if (amount < 0n) amount = 0n;

  const eth = useBalance({ address: safe });
  const wst = useReadContract({ address: WSTETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const rate = useReadContract({ address: WSTETH, abi: wstAbi, functionName: "stEthPerToken" });
  const get = useReadContract({
    address: WSTETH,
    abi: wstAbi,
    functionName: "getWstETHByStETH",
    args: [amount],
    query: { enabled: amount > 0n },
  });

  const haveEth = eth.data?.value ?? 0n;
  const haveWst = wst.data ?? 0n;
  const receive = amount > 0n ? get.data : 0n;
  const problem = amount <= 0n ? "Enter an amount." : amount > haveEth ? "Not enough ETH." : null;

  async function stake() {
    if (problem) return;
    setBusy(true);
    setMsg(null);
    try {
      await send([{ to: WSTETH, data: "0x", value: amount }]);
      setMsg({ ok: true, text: `Staked ${amt.trim()} ETH.` });
      setAmt("");
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      await Promise.all([eth.refetch(), wst.refetch(), rate.refetch()]);
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        ETH <b data-test="eth-balance">{formatEther(haveEth)} ETH</b>
      </p>
      <p className="fine">
        Staked <b data-test="wsteth-balance">{formatEther(haveWst)} wstETH</b>
      </p>
      <p className="fine">
        1 wstETH is worth <b data-test="rate">{rate.data !== undefined ? `${formatEther(rate.data)} ETH` : "…"}</b>
      </p>
      <Box
        placeholder="0.0"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        data-test="amount"
      />
      <p className="fine">
        You get <b data-test="receive">{receive !== undefined ? `${formatEther(receive)} wstETH` : "…"}</b>
      </p>
      {amt.trim() !== "" && problem && <p className="fine">{problem}</p>}
      <Go onClick={stake} busy={busy} disabled={!!problem || busy} data-test="stake">
        Stake
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

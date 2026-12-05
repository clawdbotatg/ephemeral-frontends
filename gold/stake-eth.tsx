import { useState } from "react";
import { erc20Abi, formatEther, parseAbi, parseEther, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // Ethereum, 18 decimals
const wstAbi = parseAbi(["function stEthPerToken() view returns (uint256)", "function getWstETHByStETH(uint256) view returns (uint256)"]);

export default function App() {
  return <Gate title="Stake ETH">{({ address, chainId }) => (chainId === 1 ? <Stake safe={address} /> : <Only app="Stake ETH" nets={[1]} />)}</Gate>;
}

/** Wei → a short decimal string (6 places, cut not rounded). Display only. */
function show(wei: bigint): string {
  const cut = wei - (wei % 10n ** 12n);
  return formatEther(cut);
}

function Stake({ safe }: { safe: Address }) {
  const eth = useBalance({ address: safe, chainId: 1 });
  const wst = useReadContract({ address: WSTETH, abi: erc20Abi, functionName: "balanceOf", args: [safe], chainId: 1 });
  const rate = useReadContract({ address: WSTETH, abi: wstAbi, functionName: "stEthPerToken", chainId: 1 });
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let amount = 0n;
  try {
    amount = parseEther(amt.trim()); // string → bigint, no floats
  } catch {}
  const get = useReadContract({ address: WSTETH, abi: wstAbi, functionName: "getWstETHByStETH", args: [amount], chainId: 1, query: { enabled: amount > 0n } });

  const haveEth = eth.data?.value ?? 0n;
  const haveWst = wst.data ?? 0n;
  const problem = amount <= 0n ? "Enter an amount." : eth.data === undefined ? "Loading your balance." : amount > haveEth ? "Not enough ETH." : null;

  async function stake() {
    if (problem || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      // A plain ETH transfer to wstETH stakes with Lido and mints wstETH to the sender.
      await send([{ to: WSTETH, data: "0x", value: amount }]);
      setMsg({ ok: true, text: `Staked ${amt.trim()} ETH.` });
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
      <p className="fine">
        You have <b data-test="eth-balance">{show(haveEth)} ETH</b> · <b data-test="wsteth-balance">{show(haveWst)} wstETH</b>
      </p>
      <p className="fine">
        1 wstETH = <b data-test="rate">{rate.data === undefined ? "…" : `${show(rate.data)} ETH`}</b>
      </p>
      <Box placeholder="0.0" inputMode="decimal" unit="ETH" value={amt} onChange={e => setAmt(e.target.value)} pill="Max" onPill={() => setAmt(formatEther(haveEth))} data-test="amount" />
      <p className="fine">
        You get <b data-test="receive">{amount <= 0n ? "0 wstETH" : get.data === undefined ? "…" : `${show(get.data)} wstETH`}</b>
      </p>
      {amt && problem && <p className="fine">{problem}</p>}
      <Go onClick={stake} busy={busy} disabled={busy || !!problem} data-test="stake">
        Stake
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

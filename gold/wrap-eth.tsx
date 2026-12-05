import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatEther, parseAbi, parseEther, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result, White } from "./ui";
import { errText, send, type Call } from "./tx";

const WETH: Address = "0x4200000000000000000000000000000000000006";
const wethAbi = parseAbi(["function deposit() payable", "function withdraw(uint256 wad)"]);

export default function App() {
  return <Gate title="Wrap ETH">{({ address, chainId }) => (chainId === 8453 ? <Wrap safe={address} /> : <Only app="Wrap ETH" nets={[8453]} />)}</Gate>;
}

function Wrap({ safe }: { safe: Address }) {
  const eth = useBalance({ address: safe });
  const weth = useReadContract({ address: WETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState<"wrap" | "unwrap" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let amount = 0n;
  try {
    amount = parseEther(amt);
  } catch {}
  const haveEth = eth.data?.value ?? 0n;
  const haveWeth = weth.data ?? 0n;

  async function go(kind: "wrap" | "unwrap") {
    const call: Call =
      kind === "wrap"
        ? { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: amount }
        : { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [amount] }) };
    setBusy(kind);
    setMsg(null);
    try {
      await send([call]);
      setMsg({ ok: true, text: kind === "wrap" ? `Wrapped ${amt} ETH.` : `Unwrapped ${amt} WETH.` });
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
        <b data-test="eth-balance">{formatEther(haveEth)} ETH</b> · <b data-test="weth-balance">{formatEther(haveWeth)} WETH</b>
      </p>
      <Box placeholder="0.0" inputMode="decimal" value={amt} onChange={e => setAmt(e.target.value)} data-test="amount" />
      <Go onClick={() => go("wrap")} busy={busy === "wrap"} disabled={!!busy || amount <= 0n || amount > haveEth} data-test="wrap">
        Wrap
      </Go>
      <White onClick={() => go("unwrap")} disabled={!!busy || amount <= 0n || amount > haveWeth} data-test="unwrap">
        Unwrap
      </White>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

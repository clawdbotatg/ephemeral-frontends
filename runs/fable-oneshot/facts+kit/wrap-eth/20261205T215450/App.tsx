import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatEther, parseAbi, parseEther, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

const WETH: Address = "0x4200000000000000000000000000000000000006"; // Base, 18 decimals
const wethAbi = parseAbi(["function deposit() payable", "function withdraw(uint256 wad)"]);

type Msg = { ok: boolean; text?: string } | null;

export default function App() {
  return (
    <Gate title="Wrap ETH">
      {({ address, chainId }) => (chainId === 8453 ? <Main safe={address} /> : <Only app="Wrap ETH" nets={[8453]} />)}
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const eth = useBalance({ address: safe });
  const weth = useReadContract({ address: WETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState<"wrap" | "unwrap" | null>(null);
  const [msg, setMsg] = useState<Msg>(null);

  let amount = 0n;
  try {
    amount = parseEther(amt.trim());
  } catch {}
  const haveEth = eth.data?.value ?? 0n;
  const haveWeth = weth.data ?? 0n;
  const canWrap = amount > 0n && amount <= haveEth;
  const canUnwrap = amount > 0n && amount <= haveWeth;

  async function run(kind: "wrap" | "unwrap") {
    setBusy(kind);
    setMsg(null);
    try {
      if (kind === "wrap") {
        await send([{ to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: amount }]);
        setMsg({ ok: true, text: `Wrapped ${amt.trim()} ETH.` });
      } else {
        await send([{ to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [amount] }) }]);
        setMsg({ ok: true, text: `Unwrapped ${amt.trim()} WETH.` });
      }
      setAmt("");
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      await Promise.all([eth.refetch(), weth.refetch()]);
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        ETH <b data-test="eth-balance">{formatEther(haveEth)} ETH</b>
      </p>
      <p className="fine">
        WETH <b data-test="weth-balance">{formatEther(haveWeth)} WETH</b>
      </p>
      <Box placeholder="0.0" inputMode="decimal" value={amt} onChange={e => setAmt(e.target.value)} data-test="amount" />
      {amt.trim() !== "" && amount <= 0n && <p className="fine">Enter an amount.</p>}
      {amount > 0n && !canWrap && !canUnwrap && <p className="fine">Not enough ETH or WETH.</p>}
      <Go onClick={() => run("wrap")} busy={busy === "wrap"} disabled={!canWrap || busy !== null} data-test="wrap">
        Wrap
      </Go>
      <Go onClick={() => run("unwrap")} busy={busy === "unwrap"} disabled={!canUnwrap || busy !== null} data-test="unwrap">
        Unwrap
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

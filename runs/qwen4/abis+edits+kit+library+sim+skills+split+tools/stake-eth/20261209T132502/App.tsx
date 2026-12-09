import { useState } from "react";
import { formatUnits, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { erc20Abi } from "viem";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // Ethereum mainnet, 18 decimals
const GAS: bigint = 500000000000000n; // 0.0005 ETH kept back for gas

const wstEthAbi = [
  { type: "function", name: "stEthPerToken", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "getWstETHByStETH", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "uint256" }] },
] as const;

export default function App() {
  return (
    <Gate title="Lido stake">
      {({ address, chainId }) => (chainId === 1 ? <Stake safe={address} /> : <Only app="Lido stake" nets={[1]} />)}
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
  const rate = useReadContract({ address: WSTETH, abi: wstEthAbi, functionName: "stEthPerToken" });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let wei = 0n;
  let parseError: string | null = null;
  if (amt.trim() !== "") {
    try {
      wei = parseUnits(amt.trim(), 18);
    } catch {
      parseError = "Enter a valid ETH amount.";
    }
  }

  const haveEth = eth.data?.value ?? 0n;
  const haveWst = wst.data ?? 0n;
  const ethPerWst = rate.data;

  const quote = useReadContract({
    address: WSTETH,
    abi: wstEthAbi,
    functionName: "getWstETHByStETH",
    args: [wei],
    query: { enabled: wei > 0n },
  });

  let problem: string | null = null;
  if (parseError) problem = parseError;
  else if (wei <= 0n) problem = null;
  else if (wei > haveEth) problem = "Not enough ETH.";
  else if (wei + GAS > haveEth) problem = "Leave a little ETH for gas.";

  const receive = quote.data ?? 0n;
  const canSend = !problem && wei > 0n && !busy && quote.isSuccess;

  async function stake() {
    setBusy(true);
    setMsg(null);
    try {
      await send([{ to: WSTETH, data: "0x", value: wei }]);
      setMsg({ ok: true, text: `Staked ${formatUnits(wei, 18)} ETH.` });
      setAmt("");
      setAll(false);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
      await eth.refetch();
      await wst.refetch();
      await rate.refetch();
      if (wei > 0n) quote.refetch();
    }
  }

  return (
    <div className="stack">
      <h2>Stake with Lido</h2>
      <p className="fine">
        You have <b data-test="eth-balance">{formatUnits(haveEth, 18)} ETH</b>
      </p>
      <p className="fine">
        and <b data-test="wsteth-balance">{formatUnits(haveWst, 18)} wstETH</b>
      </p>
      <p className="fine">
        1 wstETH is worth{" "}
        <b data-test="rate">{ethPerWst === undefined ? "—" : `${Number(formatUnits(ethPerWst, 18)).toFixed(4)} ETH`}</b>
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
        pillOff={all}
        onPill={() => {
          setAmt(formatUnits(haveEth > GAS ? haveEth - GAS : 0n, 18));
          setAll(true);
        }}
        data-test="amount"
      />
      <p className="fine">
        You get <b data-test="receive">{wei > 0n ? formatUnits(receive, 18) : "0"} wstETH</b>
      </p>
      {problem && <p className="err">{problem}</p>}
      <Go onClick={stake} busy={busy} disabled={!canSend} data-test="stake">
        Stake
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
      <p className="fine">Your ETH is locked in Ethereum proof-of-stake; you get wstETH, which grows in ETH value.</p>
    </div>
  );
}

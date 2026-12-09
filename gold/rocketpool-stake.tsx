import { useState } from "react";
import { encodeFunctionData, encodePacked, erc20Abi, formatEther, keccak256, parseAbi, parseEther, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

const WSTETH: Address = "0xae78736Cd615f374D3085123A210448E74Fc6393"; // rETH, Ethereum, 18 decimals
// Rocket Pool replaces its contracts on upgrades. RocketStorage never moves and knows where each one is now.
const STORAGE: Address = "0x1d8f8f00cfa6758d7bE78336684788Fb0ee0Fa46";
const POOL_KEY = keccak256(encodePacked(["string", "string"], ["contract.address", "rocketDepositPool"]));
const wstAbi = parseAbi([
  "function getExchangeRate() view returns (uint256)",
  "function getRethValue(uint256) view returns (uint256)",
  "function getAddress(bytes32) view returns (address)",
  "function deposit() payable",
]);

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
  const rate = useReadContract({ address: WSTETH, abi: wstAbi, functionName: "getExchangeRate", chainId: 1 });
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let amount = 0n;
  try {
    amount = parseEther(amt.trim()); // string → bigint, no floats
  } catch {}
  const get = useReadContract({ address: WSTETH, abi: wstAbi, functionName: "getRethValue", args: [(amount * 9995n) / 10000n], chainId: 1, query: { enabled: amount > 0n } }); // 0.05% deposit fee
  const pool = useReadContract({ address: STORAGE, abi: wstAbi, functionName: "getAddress", args: [POOL_KEY], chainId: 1 });

  const haveEth = eth.data?.value ?? 0n;
  const haveWst = wst.data ?? 0n;
  const problem = amount <= 0n ? "Enter an amount." : eth.data === undefined ? "Loading your balance." : amount > haveEth ? "Not enough ETH." : !pool.data ? "Loading." : null;

  async function stake() {
    if (problem || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      await send([{ to: pool.data!, data: encodeFunctionData({ abi: wstAbi, functionName: "deposit" }), value: amount }]);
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
        You have <b data-test="eth-balance">{show(haveEth)} ETH</b> · <b data-test="reth-balance">{show(haveWst)} rETH</b>
      </p>
      <p className="fine">
        1 rETH = <b data-test="rate">{rate.data === undefined ? "…" : `${show(rate.data)} ETH`}</b>
      </p>
      <Box placeholder="0.0" inputMode="decimal" unit="ETH" value={amt} onChange={e => setAmt(e.target.value)} pill="Max" onPill={() => setAmt(formatEther(haveEth))} data-test="amount" />
      <p className="fine">
        You get <b data-test="receive">{amount <= 0n ? "0 rETH" : get.data === undefined ? "…" : `${show(get.data)} rETH`}</b>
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

import { useState } from "react";
import { erc20Abi, formatUnits, parseAbi, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // Lido wstETH, Ethereum, 18 decimals

const wstEthAbi = parseAbi(["function stEthPerToken() view returns (uint256)"]);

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
    abi: wstEthAbi,
    functionName: "stEthPerToken",
  });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  // Typed string → wei as bigint, no floating point. Throws on a bad string.
  let wei = 0n;
  try {
    wei = parseUnits(amt, 18);
  } catch {}

  const ethBal = eth.data?.value ?? 0n;
  const rateNow = rate.data;

  // Preview in bigint only: ethWei * 1e18 / rate
  const preview =
    wei > 0n && rateNow !== undefined && rateNow > 0n ? (wei * 10n ** 18n) / rateNow : 0n;

  const problem =
    amt === ""
      ? null
      : wei <= 0n
        ? "Enter an amount above 0."
        : wei > ethBal
          ? "Not enough ETH for that amount."
          : null;
  const canStake = amt !== "" && wei > 0n && wei <= ethBal && rateNow !== undefined && !busy;

  async function stake() {
    setBusy(true);
    setMsg(null);
    try {
      // One call, one signature: plain ETH transfer to the wstETH contract.
      // It stakes with Lido and mints wstETH to the wallet in the same call.
      await send([{ to: WSTETH, data: "0x", value: wei }]);
      setMsg({
        ok: true,
        text: `Staked ${formatUnits(wei, 18)} ETH → about ${formatUnits(preview, 18)} wstETH.`,
      });
      setAmt("");
      // Refresh every number on the page.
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
        ETH <b data-test="eth-balance">{formatUnits(ethBal, 18)} ETH</b>
      </p>
      <p className="fine">
        wstETH <b data-test="wsteth-balance">{formatUnits(wst.data ?? 0n, 18)} wstETH</b>
      </p>
      <p className="fine">
        Rate{" "}
        <b data-test="rate">
          {rateNow !== undefined ? `${Number(formatUnits(rateNow, 18)).toFixed(6)} ETH` : "…"}
        </b>{" "}
        per 1 wstETH
      </p>

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        pill="Max"
        onPill={() => setAmt(formatUnits(ethBal, 18))}
        data-test="amount"
      />

      <p className="fine">
        You will get{" "}
        <b data-test="receive">{amt === "" ? "—" : `${formatUnits(preview, 18)} wstETH`}</b>
      </p>

      {problem && <p className="fine">{problem}</p>}

      <Go onClick={stake} busy={busy} disabled={!canStake} data-test="stake">
        Stake
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

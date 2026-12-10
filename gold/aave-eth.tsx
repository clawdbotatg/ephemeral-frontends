import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatEther, maxUint256, parseAbi, parseEther, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result, White } from "./ui";
import { errText, send, type Call } from "./tx";

const POOL: Address = "0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2"; // Aave v3, Ethereum
const GATEWAY: Address = "0xd01607c3C5eCABa394D8be377a08590149325722"; // WrappedTokenGatewayV3: takes and gives plain ETH
const AWETH: Address = "0x4d5F47FA6A74757f35C14fD3a6Ef8E3C9BC514E8";
const gwAbi = parseAbi([
  "function depositETH(address pool, address onBehalfOf, uint16 referralCode) payable",
  "function withdrawETH(address pool, uint256 amount, address to)",
]);

export default function App() {
  return <Gate title="Aave ETH">{({ address, chainId }) => (chainId === 1 ? <Aave safe={address} /> : <Only app="Aave ETH" nets={[1]} />)}</Gate>;
}

function Aave({ safe }: { safe: Address }) {
  const bal = useBalance({ address: safe });
  const a = useReadContract({ address: AWETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false); // Max was pressed: withdraw everything, whatever it has grown to
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let amount = 0n;
  try {
    amount = parseEther(amt);
  } catch {}
  const wallet = bal.data?.value ?? 0n;
  const pos = a.data ?? 0n;

  async function go(kind: "deposit" | "withdraw") {
    // The gateway burns the wallet's aWETH, so it needs an approval on aWETH. For "everything" the amount is not
    // known ahead (interest grows): approve all, withdraw max, then take the approval back, in the same batch.
    const approve = (n: bigint) => ({ to: AWETH, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [GATEWAY, n] }) });
    const out = (n: bigint) => ({ to: GATEWAY, data: encodeFunctionData({ abi: gwAbi, functionName: "withdrawETH", args: [POOL, n, safe] }) });
    const calls: Call[] =
      kind === "deposit"
        ? [{ to: GATEWAY, data: encodeFunctionData({ abi: gwAbi, functionName: "depositETH", args: [POOL, safe, 0] }), value: amount }]
        : all
          ? [approve(maxUint256), out(maxUint256), approve(0n)]
          : [approve(amount), out(amount)];
    setBusy(kind);
    setMsg(null);
    try {
      await send(calls);
      setMsg({ ok: true, text: kind === "deposit" ? `Deposited ${amt} ETH.` : `Withdrew ${amt} ETH.` });
      setAmt("");
      setAll(false);
      await Promise.all([bal.refetch(), a.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        In your wallet: <b data-test="eth-balance">{formatEther(wallet)} ETH</b>
      </p>
      <p className="fine">
        In Aave: <b data-test="position">{formatEther(pos)} ETH</b>
      </p>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => (setAmt(e.target.value), setAll(false))}
        pill="Max"
        onPill={() => (setAmt(formatEther(pos)), setAll(true))}
        data-test="amount"
      />
      <Go onClick={() => go("deposit")} busy={busy === "deposit"} disabled={!!busy || amount <= 0n || amount > wallet} data-test="deposit">
        Deposit
      </Go>
      <White onClick={() => go("withdraw")} disabled={!!busy || amount <= 0n || (!all && amount > pos)} data-test="withdraw">
        Withdraw
      </White>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

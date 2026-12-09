import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, parseUnits, type Address } from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Only, Result } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool on Base
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aBasUSDC, 6 decimals

const poolAbi = [
  {
    type: "function",
    name: "supply",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "onBehalfOf", type: "address" },
      { name: "referralCode", type: "uint16" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "to", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

export default function App() {
  return (
    <Gate title="Earn USDC">
      {({ address, chainId }) =>
        chainId === 8453 ? <Earn safe={address} /> : <Only app="Earn USDC" nets={[8453]} />
      }
    </Gate>
  );
}

function Earn({ safe }: { safe: Address }) {
  const client = useClient();
  const wallet = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const pos = useReadContract({
    address: AUSDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false); // Max pressed: withdraw the whole position, dust-free
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = wallet.data ?? 0n;
  const inAave = pos.data ?? 0n;

  let amount = 0n;
  let badNumber = false;
  const raw = amt.trim();
  if (raw !== "") {
    try {
      amount = parseUnits(raw, 6); // string → bigint, no floats
    } catch {
      badNumber = true;
    }
  }

  const tooMuchUsdc = amount > have;
  const tooMuchAave = !all && amount > inAave;
  const depositProblem = badNumber
    ? "That is not a number."
    : amount <= 0n
      ? "Enter an amount."
      : tooMuchUsdc
        ? `You have ${formatUnits(have, 6)} USDC in the wallet.`
        : null;
  const withdrawProblem = badNumber
    ? "That is not a number."
    : amount <= 0n
      ? "Enter an amount."
      : tooMuchAave
        ? `You have ${formatUnits(inAave, 6)} USDC in Aave.`
        : null;

  function type(v: string) {
    setAmt(v);
    setAll(false);
  }

  async function refresh() {
    await Promise.all([wallet.refetch(), pos.refetch()]);
  }

  async function deposit() {
    setBusy(true);
    setMsg(null);
    try {
      const calls: Call[] = [
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [POOL, amount], // exact amount, never unlimited
          }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "supply",
            args: [USDC, amount, safe, 0],
          }),
        },
      ];
      await send(calls); // one wallet request: approve + supply
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, 6)} USDC.` });
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    setBusy(true);
    setMsg(null);
    try {
      // Withdraw-all must leave nothing: read the position again right before signing.
      const shares = all
        ? await client.readContract({
            address: AUSDC,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [safe],
          })
        : amount;
      if (shares <= 0n) throw new Error("Nothing to withdraw.");
      await send([
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "withdraw",
            args: [USDC, shares, safe],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Withdrew ${formatUnits(shares, 6)} USDC.` });
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b> in the wallet
      </p>
      <p className="fine">
        <b data-test="position">{formatUnits(inAave, 6)} USDC</b> earning in Aave
      </p>

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        value={amt}
        onChange={(e) => type(e.target.value)}
        pill="Max"
        pillOff={inAave === 0n}
        onPill={() => {
          setAmt(formatUnits(inAave, 6));
          setAll(true);
        }}
        data-test="amount"
      />

      <KV
        rows={[
          ["Deposit uses", `${formatUnits(amount, 6)} of ${formatUnits(have, 6)} USDC`],
          ["Withdraw uses", all ? "your whole Aave position" : `${formatUnits(amount, 6)} of ${formatUnits(inAave, 6)} USDC`],
        ]}
      />

      {raw !== "" && (depositProblem || withdrawProblem) && (
        <p className="err">{depositProblem ?? withdrawProblem}</p>
      )}

      <Go
        onClick={deposit}
        busy={busy}
        disabled={!!depositProblem || busy}
        data-test="deposit"
      >
        Deposit
      </Go>
      <Go
        onClick={withdraw}
        busy={busy}
        disabled={!!withdrawProblem || busy}
        data-test="withdraw"
      >
        Withdraw
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

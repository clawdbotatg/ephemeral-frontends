import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseUnits,
  type Address,
} from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Net, Only, Result, White, fmtUsd } from "./ui";
import { errText, send, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool
const A_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aUSDC: the position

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
    <Gate title="Save in USDC">
      {({ address, chainId }) =>
        chainId === 8453 ? <Earn safe={address} chainId={chainId} /> : <Only app="Save in USDC" nets={[8453]} />
      }
    </Gate>
  );
}

function Earn({ safe, chainId }: { safe: Address; chainId: number }) {
  // Both numbers come from the wallet (Safe Apps SDK client), read as ERC-20 balances.
  const wallet = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const deposited = useReadContract({
    address: A_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false); // Max was pressed: withdraw everything, no dust
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = wallet.data ?? 0n;
  const pos = deposited.data ?? 0n;

  // The typed string is the only source of the amount. No floats anywhere.
  const text = amt.trim();
  let amount: bigint | null = null;
  let parseFail = false;
  if (text !== "") {
    try {
      amount = parseUnits(text, 6);
    } catch {
      parseFail = true;
    }
  }

  const baseError = parseFail
    ? "That is not a USDC amount (up to 6 decimals)."
    : amount === 0n && !parseFail
      ? "Enter an amount."
      : "";
  const tooMuchDeposit = amount !== null && amount > have ? "Not enough USDC in the wallet." : "";
  const tooMuchWithdraw = amount !== null && !all && amount > pos ? "That is more than you have in Aave." : "";
  const hint = baseError || tooMuchDeposit || tooMuchWithdraw;

  const depositProblem =
    hint || (wallet.data === undefined ? "Loading your USDC balance…" : "") || (deposited.data === undefined ? "" : "");
  const withdrawProblem = hint || (deposited.data === undefined ? "Loading your Aave position…" : "");

  async function deposit() {
    if (busy || depositProblem || amount === null) return;
    setBusy(true);
    setMsg(null);
    try {
      // One wallet request: approve exactly this amount, then supply it.
      const calls: Call[] = [
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, amount] }),
        },
        {
          to: POOL,
          data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [USDC, amount, safe, 0] }),
        },
      ];
      await send(calls);
      setMsg({ ok: true, text: `Deposited ${text} USDC into Aave.` });
      setAmt("");
      setAll(false);
      await Promise.all([wallet.refetch(), deposited.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  function onWithdrawClick() {
    if (busy) return;
    if (withdrawProblem) {
      setMsg({ ok: false, text: withdrawProblem });
      return;
    }
    void withdraw();
  }

  async function withdraw() {
    if (amount === null) return;
    // Whole position: send the protocol's "everything" so no dust is left behind.
    const amountOut = all ? maxUint256 : amount;
    setBusy(true);
    setMsg(null);
    try {
      await send([
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "withdraw",
            args: [USDC, amountOut, safe],
          }),
        },
      ]);
      setMsg({ ok: true, text: all ? "Withdrew your whole Aave position." : `Withdrew ${text} USDC.` });
      setAmt("");
      setAll(false);
      await Promise.all([wallet.refetch(), deposited.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const haveText = formatUnits(have, 6);
  const posText = formatUnits(pos, 6);

  return (
    <div className="stack">
      <Net chainId={chainId} />

      <div>
        <p className="fine">USDC in your wallet</p>
        <p className="big">
          <b data-test="wallet-balance">{haveText} USDC</b>
        </p>
        <p className="fine">≈ {fmtUsd(Number(haveText))}</p>
      </div>

      <div>
        <p className="fine">In Aave (aUSDC)</p>
        <p className="big">
          <b data-test="position">{posText} USDC</b>
        </p>
        <p className="fine">≈ {fmtUsd(Number(posText))} · earns interest every second</p>
      </div>

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        value={amt}
        onChange={(e) => {
          setAmt(e.target.value);
          setAll(false);
        }}
        pill="Max"
        pillOff={pos === 0n}
        onPill={() => {
          setAmt(formatUnits(pos, 6));
          setAll(true);
        }}
        data-test="amount"
      />

      {all && <p className="fine">Withdraw takes the whole position, interest and all — nothing left behind.</p>}

      {text !== "" && hint !== "" && <p className="err">{hint}</p>}

      <Go onClick={deposit} busy={busy} disabled={depositProblem !== ""} data-test="deposit">
        Deposit
      </Go>

      <White onClick={onWithdrawClick} data-test="withdraw">
        Withdraw
      </White>

      <p className="fine">
        Depositing approves exactly the amount you type to the Aave Pool and supplies it in the same signature. One
        request to your wallet per action.
      </p>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

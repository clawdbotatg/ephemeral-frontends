import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, maxUint256, parseUnits, type Address } from "viem";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, Net, Only, Result, White, fmtUsd } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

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

type Msg = { ok: boolean; text?: string };

export default function App() {
  return (
    <Gate title="Save in USDC">
      {({ address, chainId }) =>
        chainId === 8453 ? <Earn safe={address} chainId={chainId} /> : <Only app="Save in USDC" nets={[8453]} />
      }
    </Gate>
  );
}

// A rejection from the wallet must never leave the page silent.
function why(e: unknown): string {
  try {
    const t = errText(e);
    return t && t.trim().length > 0 ? t : "The wallet did not send that transaction.";
  } catch {
    return "The wallet did not send that transaction.";
  }
}

function Earn({ safe, chainId }: { safe: Address; chainId: number }) {
  const client = useClient();

  // Both numbers in one read, so they always agree. Polled as well as refetched
  // after a transaction: the aUSDC balance grows on its own.
  const q = useQuery({
    queryKey: ["aave-usdc", safe],
    queryFn: async () => {
      const [have, pos] = await Promise.all([
        client.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
        client.readContract({ address: A_USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
      ]);
      return { have, pos };
    },
    refetchInterval: 15000,
  });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false); // Max was pressed: take the whole position
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg | null>(null);

  const have = q.data?.have ?? 0n;
  const pos = q.data?.pos ?? 0n;
  const ready = q.data !== undefined;

  // The typed string is the only source of an amount. No floats, ever.
  const text = amt.trim();
  let amount: bigint | null = null;
  let invalid = false;
  if (text !== "") {
    try {
      amount = parseUnits(text, 6);
    } catch {
      invalid = true;
    }
  }

  const invalidMsg = invalid ? "Use a USDC amount like 25.50." : amount !== null && amount <= 0n ? "Enter an amount." : "";
  const walletShort = ready && amount !== null && amount > have ? "Not enough USDC in your wallet." : "";
  const positionShort = ready && amount !== null && amount > pos ? "That is more than you have in Aave." : "";
  const nothing = "You have nothing in Aave to withdraw.";

  const depositProblem = invalidMsg || walletShort;
  const withdrawProblem = all ? (ready && pos === 0n ? nothing : "") : invalidMsg || positionShort;
  const hint = all && pos === 0n ? nothing : invalidMsg || walletShort || positionShort;

  function notReady(): string {
    if (q.isError) return "Could not read your balances. Press Try again.";
    if (!ready) return "Still reading your balances from the wallet.";
    return "";
  }

  // One wallet request per action; the page never waits on a read to finish.
  async function run(calls: Call[], done: string) {
    setBusy(true);
    setMsg(null);
    try {
      await send(calls);
      setMsg({ ok: true, text: done }); // success lands before any refresh
      setAmt("");
      setAll(false);
    } catch (e) {
      setMsg({ ok: false, text: why(e) });
    } finally {
      setBusy(false);
      void q.refetch(); // every number on the page
    }
  }

  async function deposit() {
    if (busy) {
      setMsg({ ok: false, text: "One action at a time — wait for the wallet." });
      return;
    }
    if (depositProblem) {
      setMsg({ ok: false, text: depositProblem });
      return;
    }
    const wait = notReady();
    if (wait) {
      setMsg({ ok: false, text: wait });
      return;
    }
    const value = amount;
    if (value === null || value <= 0n) {
      setMsg({ ok: false, text: "Enter an amount." });
      return;
    }
    await run(
      [
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, value] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [USDC, value, safe, 0] }) },
      ],
      `Deposited ${text} USDC into Aave.`,
    );
  }

  async function withdraw() {
    if (busy) {
      setMsg({ ok: false, text: "One action at a time — wait for the wallet." });
      return;
    }
    if (withdrawProblem) {
      setMsg({ ok: false, text: withdrawProblem });
      return;
    }
    const wait = notReady();
    if (wait) {
      setMsg({ ok: false, text: wait });
      return;
    }
    // Max: the protocol's "everything", so interest and all leaves nothing behind.
    const value = all ? maxUint256 : amount;
    if (value === null || value <= 0n) {
      setMsg({ ok: false, text: "Enter an amount." });
      return;
    }
    await run(
      [
        {
          to: POOL,
          data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [USDC, value, safe] }),
        },
      ],
      all ? "Withdrew your whole Aave position." : `Withdrew ${text} USDC.`,
    );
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
        onPill={() => {
          setAmt(formatUnits(pos, 6));
          setAll(true);
        }}
        data-test="amount"
      />

      {all && <p className="fine">Withdraw takes the whole position, interest included — nothing left behind.</p>}

      {(text !== "" || all) && hint !== "" && <p className="err">{hint}</p>}

      <Go onClick={deposit} busy={busy} disabled={!!depositProblem} data-test="deposit">
        Deposit
      </Go>

      <White onClick={withdraw} data-test="withdraw">
        Withdraw
      </White>

      {q.isError && (
        <div className="stack">
          <p className="err">Could not read your balances from the wallet.</p>
          <White onClick={() => void q.refetch()} data-test="retry">
            Try again
          </White>
        </div>
      )}

      <p className="fine">
        A deposit approves exactly the amount you typed to the Aave Pool and supplies it in the same signature — one
        request to your wallet.
      </p>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

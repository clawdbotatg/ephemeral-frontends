import { useState } from "react";
import { erc20Abi, formatUnits, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Net, Only, Result } from "./ui";
import { errText, send, type Call } from "./tx";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // Lido wstETH, Ethereum, 18 decimals
const ETH_USD: Address = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"; // Chainlink ETH / USD, 8 decimals

const WAD = 10n ** 18n;
const FEE = 500000000000000n; // 0.0005 ETH kept back so the wallet can still pay for the transaction

const wstEthAbi = [
  {
    type: "function",
    name: "stEthPerToken",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "getWstETHByStETH",
    stateMutability: "view",
    inputs: [{ name: "_stETHAmount", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const aggregatorAbi = [
  {
    type: "function",
    name: "latestRoundData",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
  },
] as const;

export default function App() {
  return (
    <Gate title="Lido stake">
      {({ address, chainId }) =>
        chainId === 1 ? <Stake safe={address} chainId={chainId} /> : <Only app="Lido stake" nets={[1]} />
      }
    </Gate>
  );
}

function Stake({ safe, chainId }: { safe: Address; chainId: number }) {
  const eth = useBalance({ address: safe });
  const wst = useReadContract({
    address: WSTETH,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const rate = useReadContract({ address: WSTETH, abi: wstEthAbi, functionName: "stEthPerToken" });
  const px = useReadContract({ address: ETH_USD, abi: aggregatorAbi, functionName: "latestRoundData" });

  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  // string -> bigint, never a float on the way to the chain
  let typed = amt.trim();
  if (typed.startsWith(".")) typed = `0${typed}`;
  let amount = 0n;
  let bad = false;
  if (typed) {
    if (!/^\d+(\.\d*)?$/.test(typed)) bad = true;
    else {
      try {
        amount = parseUnits(typed, 18);
      } catch {
        bad = true;
      }
    }
  }

  const quote = useReadContract({
    address: WSTETH,
    abi: wstEthAbi,
    functionName: "getWstETHByStETH",
    args: [amount],
    query: { enabled: amount > 0n },
  });

  const have = eth.data?.value ?? 0n;
  const staked = wst.data ?? 0n;
  const per = rate.data ?? 0n;

  // the contract's own answer, with an identical local estimate while that read is in flight
  const onchain = quote.data;
  const receive = amount > 0n && per > 0n ? (onchain ?? (amount * WAD) / per) : 0n;

  // fiat context (display only)
  const round = px.data as unknown as readonly (bigint | undefined)[] | undefined;
  const answerRaw = round?.[1];
  const usd = answerRaw !== undefined && answerRaw > 0n ? Number(formatUnits(answerRaw, 8)) : 0;
  const updatedRaw = round?.[3];
  const stale = updatedRaw === undefined || Date.now() / 1000 - Number(updatedRaw) > 7200;
  const fiat = (v: bigint) => (usd > 0 ? ` · ≈ ${money(Number(v) * usd)}` : "");

  const maxText = have > FEE ? trimmed(have - FEE) : trimmed(have);

  let problem: string | null = null;
  if (typed) {
    if (bad) problem = "Enter a number.";
    else if (amount <= 0n) problem = "Enter an amount.";
    else if (have === 0n) problem = "This wallet has no ETH.";
    else if (amount > have) problem = `Not enough ETH — you have ${units(have, 6)} ETH.`;
    else if (have - amount < FEE) problem = "Leave 0.0005 ETH for network fees.";
  }
  const disabled = !!problem || busy || !eth.data || !rate.data;

  async function stake() {
    if (disabled) return;
    setBusy(true);
    setMsg(null);
    try {
      const got = receive;
      // one request to the wallet: a plain transfer of ETH to the wstETH contract
      const calls: Call[] = [{ to: WSTETH, data: "0x", value: amount }];
      await send(calls);
      setMsg({ ok: true, text: `Staked ${trimmed(amount)} ETH — received ${units(got, 6)} wstETH.` });
      setAmt("");
      const settled = [eth.refetch(), wst.refetch(), rate.refetch(), px.refetch()];
      await Promise.all(settled.map((p) => p.catch(() => undefined)));
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <Net chainId={chainId} />

      <div>
        <h2>Stake ETH with Lido</h2>
        <p className="fine">
          Your ETH is sent straight to the wstETH contract. Lido stakes it and mints wstETH to this wallet in the
          same transaction.
        </p>
      </div>

      <div>
        <p className="big">
          <b data-test="eth-balance">{units(have, 6)} ETH</b>{" "}
          <span className="fine">in this wallet{fiat(have)}</span>
        </p>
        <p>
          <b data-test="wsteth-balance">{units(staked, 6)} wstETH</b>{" "}
          <span className="fine">staked{fiat(staked)}</span>
        </p>
        <p className="fine">
          <b data-test="rate">{units(per, 6)} ETH</b> per 1 wstETH
          {usd > 0 && (
            <span className="fine">
              {" "}
              · ETH {money(usd)}
              {stale ? " (stale)" : ""}
            </span>
          )}
        </p>
        {eth.isPending && <p className="fine">Reading your balances…</p>}
        {px.isError && <p className="fine">ETH price unavailable.</p>}
        {rate.isError && <p className="err">Could not read the wstETH rate.</p>}
      </div>

      <Box
        placeholder="0.0"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={(e) => {
          setAmt(e.target.value);
          setMsg(null);
        }}
        pill="Max"
        onPill={() => {
          setAmt(maxText);
          setMsg(null);
        }}
        data-test="amount"
      />

      <p className="fine">
        You will receive <b data-test="receive">{units(receive, 6)} wstETH</b>
        {fiat(receive)}
      </p>

      {problem && <p className="err">{problem}</p>}

      <Go onClick={stake} busy={busy} disabled={disabled} data-test="stake">
        Stake ETH
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>

      <p className="fine">One transaction, signed in your wallet. wstETH grows in ETH value over time.</p>
    </div>
  );
}

/** bigint at 18 decimals, shown with `n` decimals (truncated, no floats). */
function units(v: bigint, n: number): string {
  const drop = 18 - n;
  return formatUnits(drop > 0 ? v / 10n ** BigInt(drop) : v, n);
}

/** bigint at 18 decimals as a short string, for putting back into an input. */
function trimmed(v: bigint): string {
  const s = formatUnits(v, 18);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}

function money(n: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 2,
  }).format(n);
}

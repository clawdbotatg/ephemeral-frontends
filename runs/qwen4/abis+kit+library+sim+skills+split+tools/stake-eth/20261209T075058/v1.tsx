import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { formatUnits, erc20Abi, type Address } from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Net, Only, Result, White } from "./ui";
import { errText, send, useClient } from "./tx";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // Lido wstETH, Ethereum, 18 dp
const ETHUSD: Address = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"; // Chainlink ETH/USD, Ethereum

export default function App() {
  return (
    <Gate title="Lido stake">
      {({ address, chainId }) =>
        chainId === 1 ? <Stake safe={address} chainId={chainId} /> : <Only app="Lido stake" nets={[1]} />
      }
    </Gate>
  );
}

/** Whole-coin string → wei, in bigint. No floats anywhere. */
function parseEth(s: string): bigint | null {
  const t = s.trim();
  if (t === "" || !/^\d*(\.\d*)?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  if (frac.length > 18) return null;
  return BigInt((whole === "" ? "0" : whole) + frac.padEnd(18, "0"));
}

/** bigint wei → a short decimal string, trailing zeros trimmed (max `dp`). */
function dec(v: bigint, dp = 6): string {
  const [whole, frac] = formatUnits(v, 18).split(".");
  const cut = frac ? frac.slice(0, dp).replace(/0+$/, "") : "";
  return cut ? `${whole}.${cut}` : whole;
}

function Stake({ safe, chainId }: { safe: Address; chainId: number }) {
  const client = useClient();

  const eth = useReadContract({
    address: WSTETH,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const rate = useReadContract({
    address: WSTETH,
    abi: erc20Abi,
    functionName: "stEthPerToken",
  } as never);
  const bal = useBalanceSafe(safe);

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = eth.data ?? 0n;
  const perToken = (rate.data as bigint | undefined) ?? 0n;

  const parsed = useMemo(() => parseEth(amt), [amt]);
  const badSyntax = amt.trim() !== "" && parsed === null;
  const amount = all && have > 0n ? have : parsed ?? 0n;

  // Preview straight from Lido — 1 wstETH ≠ 1 ETH, so never divide locally.
  const preview = useQuery({
    queryKey: ["preview", WSTETH, amount.toString()],
    queryFn: async () =>
      client.readContract({
        address: WSTETH,
        abi: [{ inputs: [{ name: "stETHAmount", type: "uint256" }], name: "getWstETHByStETH", outputs: [{ type: "uint256" }], stateMutability: "view", type: "function" }],
        functionName: "getWstETHByStETH",
        args: [amount],
      }) as Promise<bigint>,
    enabled: amount > 0n,
  });
  const getting = preview.data ?? 0n;

  const price = useQuery({
    queryKey: ["ethusd", ETHUSD],
    queryFn: async () => {
      const abi = [
        { inputs: [], name: "decimals", outputs: [{ type: "uint8" }], stateMutability: "view", type: "function" },
        { inputs: [], name: "latestRoundData", outputs: [{ name: "roundId", type: "uint80" }, { name: "answer", type: "int256" }, { name: "startedAt", type: "uint256" }, { name: "updatedAt", type: "uint256" }, { name: "answeredInRound", type: "uint80" }], stateMutability: "view", type: "function" },
      ] as const;
      const [d, r] = (await Promise.all([
        client.readContract({ address: ETHUSD, abi, functionName: "decimals" }),
        client.readContract({ address: ETHUSD, abi, functionName: "latestRoundData" }),
      ])) as [number, { answer: bigint }];
      return Number(formatUnits(r.answer < 0n ? -r.answer : r.answer, d));
    },
    staleTime: 60_000,
  });

  const usd = (tokenAmount: bigint) =>
    price.data ? `≈ $${Number(formatUnits(tokenAmount, 18) * price.data).toLocaleString("en-US", { maximumFractionDigits: 2 })}` : "price unavailable";

  const gasLeft = have - amount;
  const problem = badSyntax
    ? "Enter a valid ETH amount (up to 18 decimals)."
    : amount <= 0n
      ? "Enter an amount."
      : parsed !== null && parsed > have
        ? "Not enough ETH."
        : parsed !== null && gasLeft < 10n ** 15n && !all
          ? "Leave a little ETH for gas."
          : getting <= 0n && parsed !== null
            ? "That amount would mint no wstETH."
            : null;

  async function stake() {
    setBusy(true);
    setMsg(null);
    try {
      // One call: plain ETH transfer to the wstETH contract stakes with Lido and mints wstETH. No approval.
      await send([{ to: WSTETH, data: "0x", value: amount }]);
      setMsg({ ok: true, text: `Staked ${dec(amount)} ETH — about ${dec(getting)} wstETH minted.` });
      setAmt("");
      setAll(false);
      await Promise.all([eth.refetch(), rate.refetch(), bal.refetch(), preview.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        <Net chainId={chainId} /> · staking with Lido. Your ETH is locked in Lido and you receive wstETH.
      </p>

      <KV
        rows={[
          ["ETH balance", `${dec(bal.data ?? 0n)} ETH`],
          ["wstETH balance", `${dec(have)} wstETH`],
          ["1 wstETH is worth", `${Number(formatUnits(perToken, 18)).toFixed(4)} ETH`],
          ["Your ETH", usd(bal.data ?? 0n)],
          ["Your wstETH", usd(have)],
        ]}
      />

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
        pillOff={have <= 0n}
        onPill={() => {
          setAmt(formatUnits(have, 18));
          setAll(true);
        }}
        data-test="amount"
      />

      <p className="fine">
        You will receive <b data-test="receive">{dec(getting)} wstETH</b> ({usd(getting)})
      </p>

      <Go onClick={stake} busy={busy} disabled={!!problem} data-test="stake">
        Stake
      </Go>

      <White onClick={() => { setAmt(""); setAll(false); setMsg(null); }} data-test="reset">
        Clear
      </White>

      {(amt || problem) && problem && <p className="err">{problem}</p>}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

function useBalanceSafe(safe: Address) {
  return useReadContract({
    address: safe,
    abi: [{ inputs: [], name: "x", outputs: [], stateMutability: "view", type: "function" }],
    functionName: "x",
    query: { enabled: false },
  }) as { data: bigint | undefined; refetch: () => void };
}

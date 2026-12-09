import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, parseUnits, type Address } from "viem";
import { useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, Only, Result, Row, Rows, fmtUsd } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals

const vaultAbi = [
  { type: "function", name: "asset", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "convertToAssets", stateMutability: "view", inputs: [{ name: "shares", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "deposit", stateMutability: "nonpayable", inputs: [{ name: "assets", type: "uint256" }, { name: "receiver", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "assets", type: "uint256" }, { name: "receiver", type: "address" }, { name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "redeem", stateMutability: "nonpayable", inputs: [{ name: "shares", type: "uint256" }, { name: "receiver", type: "address" }, { name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

type Vault = { address: Address; name: string; apy: number | null; tvl: number };
type Position = { shares: bigint; assets: bigint };

export default function App() {
  return <Gate title="Earn USDC">{({ address, chainId }) => (chainId === 8453 ? <Earn safe={address} /> : <Only app="Earn USDC" nets={[8453]} />)}</Gate>;
}

function apyText(apy: number | null): string {
  return apy === null ? "—" : `${(apy * 100).toFixed(2)}%`;
}

function Earn({ safe }: { safe: Address }) {
  const client = useClient();
  const bal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });

  // Vault list from the Morpho API, each verified on chain through the wallet: keep only vaults whose asset() is USDC.
  const q = useQuery({
    queryKey: ["vaults", safe],
    queryFn: async (): Promise<Vault[]> => {
      const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy}}}}`;
      const res = await fetch("https://api.morpho.org/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 10 } }),
      });
      if (!res.ok) throw new Error("Could not load vault list.");
      const json = (await res.json()) as {
        data?: {
          vaults?: {
            items?: {
              address: string;
              name: string;
              state?: { totalAssetsUsd?: number; netApy?: number | null };
            }[];
          };
        };
      };
      const items = json.data?.vaults?.items ?? [];
      const out: Vault[] = [];
      for (const it of items) {
        if (out.length >= 6) break;
        try {
          const asset = (await client.readContract({ address: it.address as Address, abi: vaultAbi, functionName: "asset" })) as Address;
          if (asset.toLowerCase() !== USDC.toLowerCase()) continue;
          out.push({
            address: it.address as Address,
            name: it.name,
            apy: it.state?.netApy ?? null,
            tvl: it.state?.totalAssetsUsd ?? 0,
          });
        } catch {
          // unreadable vault: skip it
        }
      }
      return out;
    },
  });

  const [picked, setPicked] = useState<Address | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  // Position: shares first, then convert to USDC assets (share decimals may differ).
  const posQ = useQuery({
    queryKey: ["position", picked, safe],
    enabled: picked !== null,
    queryFn: async (): Promise<Position> => {
      const shares = (await client.readContract({ address: picked as Address, abi: vaultAbi, functionName: "balanceOf", args: [safe] })) as bigint;
      const assets = (await client.readContract({ address: picked as Address, abi: vaultAbi, functionName: "convertToAssets", args: [shares] })) as bigint;
      return { shares, assets };
    },
  });

  const have = bal.data ?? 0n;
  const pos = posQ.data;

  let amount = 0n;
  let amountOk = true;
  try {
    amount = parseUnits(amt.trim() === "" ? "0" : amt.trim(), 6); // string → bigint, never floats
  } catch {
    amountOk = false;
  }

  const depositProblem = !amountOk
    ? "Enter a valid amount."
    : amount <= 0n
      ? "Enter an amount."
      : amount > have
        ? "Not enough USDC in the wallet."
        : null;
  const withdrawProblem = !amountOk
    ? "Enter a valid amount."
    : amount <= 0n
      ? "Enter an amount."
      : pos !== undefined && amount > pos.assets
        ? "More than your position."
        : null;

  async function refresh() {
    await Promise.all([bal.refetch(), posQ.refetch(), q.refetch()]);
  }

  async function deposit() {
    if (!picked || depositProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      const calls: Call[] = [
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [picked, amount] }) },
        { to: picked, data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, safe] }) },
      ];
      await send(calls); // one wallet request: approve the exact amount, then deposit
      setMsg({ ok: true, text: `Deposited ${amt.trim()} USDC.` });
      setAmt("");
      setAll(false);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
      await refresh();
    }
  }

  async function withdraw() {
    if (!picked || withdrawProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      let call: Call;
      if (all) {
        // Max: redeem the whole share balance, read just before sending, so nothing is left behind.
        const shares = (await client.readContract({ address: picked, abi: vaultAbi, functionName: "balanceOf", args: [safe] })) as bigint;
        call = { to: picked, data: encodeFunctionData({ abi: vaultAbi, functionName: "redeem", args: [shares, safe, safe] }) };
      } else {
        call = { to: picked, data: encodeFunctionData({ abi: vaultAbi, functionName: "withdraw", args: [amount, safe, safe] }) };
      }
      await send([call]);
      setMsg({ ok: true, text: all ? "Withdrawn everything." : `Withdrew ${amt.trim()} USDC.` });
      setAmt("");
      setAll(false);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
      await refresh();
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        Wallet <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>

      <h2>Vaults</h2>
      {q.isLoading && <p className="fine">Loading vaults…</p>}
      {q.isError && <p className="err">Could not load the vault list.</p>}
      {q.data && (
        <Rows>
          {q.data.map(v => (
            <Row
              key={v.address}
              title={v.name}
              right={apyText(v.apy)}
              rightSub={fmtUsd(v.tvl)}
              on={picked === v.address}
              onClick={() => {
                setPicked(v.address);
                setAmt("");
                setAll(false);
                setMsg(null);
              }}
              data-test="vault"
              data-address={v.address}
            />
          ))}
        </Rows>
      )}

      {picked && (
        <>
          <p className="fine">
            You have{" "}
            <b data-test="position">{pos === undefined ? "…" : formatUnits(pos.assets, 6)} USDC</b>{" "}
            in this vault
          </p>
          <Box
            placeholder="0.00"
            inputMode="decimal"
            unit="USDC"
            value={amt}
            onChange={e => {
              setAmt(e.target.value);
              setAll(false);
            }}
            pill="Max"
            pillOff={all}
            onPill={() => {
              if (pos !== undefined && pos.assets > 0n) {
                setAmt(formatUnits(pos.assets, 6));
                setAll(true);
              }
            }}
            data-test="amount"
          />
          <Go onClick={deposit} busy={busy} disabled={!!depositProblem || busy}>
            Deposit
          </Go>
          <Go onClick={withdraw} disabled={!!withdrawProblem || busy}>
            Withdraw
          </Go>
          {(amt !== "" || all) && (depositProblem || withdrawProblem) && (
            <p className="fine">{all ? withdrawProblem : depositProblem}</p>
          )}
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

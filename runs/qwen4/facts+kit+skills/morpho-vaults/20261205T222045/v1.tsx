import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  isAddress,
  parseUnits,
  type Address,
} from "viem";
import { useQuery } from "@tanstack/react-query";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Net, Only, Progress, Result, Row, Rows, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const DEC = 6;

const vaultAbi = [
  { name: "asset", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  {
    name: "balanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    name: "convertToAssets",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "shares", type: "uint256" }],
    outputs: [{ type: "uint256" }],
  },
  {
    name: "deposit",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    name: "withdraw",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    name: "redeem",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "shares", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
] as const;

type Vault = {
  address: Address;
  name: string;
  apy: number | null;
  tvl: number;
  curators: string | null;
};

export default function App() {
  return (
    <Gate title="Morpho USDC yield">
      {({ address, chainId }) =>
        chainId === 8453 ? (
          <Main safe={address} />
        ) : (
          <Only app="Morpho USDC yield" nets={[8453]} />
        )
      }
    </Gate>
  );
}

async function loadVaults(client: ReturnType<typeof useClient>): Promise<Vault[]> {
  const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
  const res = await fetch("https://api.morpho.org/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }),
  });
  if (!res.ok) throw new Error(`Vault list failed (${res.status})`);
  const json = await res.json();
  const items: any[] = json?.data?.vaults?.items ?? [];
  const kept: Vault[] = [];
  for (const it of items) {
    const addr = it?.address;
    if (typeof addr !== "string" || !isAddress(addr)) continue;
    // Never trust the list: read asset() on the vault itself.
    let asset: Address | undefined;
    try {
      asset = await client.readContract({
        address: addr as Address,
        abi: vaultAbi,
        functionName: "asset",
      });
    } catch {
      continue;
    }
    if (!asset || asset.toLowerCase() !== USDC.toLowerCase()) continue;
    kept.push({
      address: addr as Address,
      name: typeof it?.name === "string" && it.name ? it.name : shortAddr(addr as Address),
      apy: typeof it?.state?.netApy === "number" ? it.state.netApy : null,
      tvl: typeof it?.state?.totalAssetsUsd === "number" ? it.state.totalAssetsUsd : 0,
      curators: Array.isArray(it?.state?.curators)
        ? it.state.curators.map((c: any) => c?.name).filter(Boolean).join(", ") || null
        : null,
    });
  }
  return kept;
}

function shortAddr(a: string) {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

function rateText(apy: number | null) {
  return apy === null ? "rate n/a" : `${(apy * 100).toFixed(2)}%`;
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();
  const bal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const [t0] = useState(() => Date.now());
  const listQ = useQuery({ queryKey: ["usdc-vaults"], queryFn: () => loadVaults(client) });

  const [vault, setVault] = useState<Address | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const posQ = useQuery({
    queryKey: ["position", vault, safe],
    enabled: !!vault,
    queryFn: async () => {
      const v = vault as Address;
      const shares = await client.readContract({
        address: v,
        abi: vaultAbi,
        functionName: "balanceOf",
        args: [safe],
      });
      const assets = await client.readContract({
        address: v,
        abi: vaultAbi,
        functionName: "convertToAssets",
        args: [shares],
      });
      return { shares, assets };
    },
  });

  const have = bal.data ?? 0n;
  const pos = posQ.data?.assets ?? 0n;

  let amount = 0n;
  try {
    amount = parseUnits(amt.trim() === "" ? "0" : amt.trim(), DEC);
  } catch {
    amount = 0n;
  }

  const picked = vault ? (listQ.data ?? []).find((v) => v.address === vault) ?? null : null;

  const depositProblem = !vault
    ? "Pick a vault."
    : amount <= 0n
      ? "Enter an amount."
      : amount > have
        ? "Not enough USDC in the wallet."
        : null;

  const withdrawProblem = !vault
    ? "Pick a vault."
    : pos === 0n
      ? "Nothing deposited in this vault."
      : all
        ? null
        : amount <= 0n
          ? "Enter an amount."
          : amount > pos
            ? "That is more than you have in this vault."
            : null;

  async function refresh() {
    await Promise.all([bal.refetch(), posQ.refetch(), listQ.refetch()]);
  }

  function pick(address: Address) {
    if (vault === address) return;
    setVault(address);
    setAmt("");
    setAll(false);
    setMsg(null);
  }

  async function deposit() {
    if (!vault || depositProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      const calls: Call[] = [
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [vault, amount],
          }),
        },
        {
          to: vault,
          data: encodeFunctionData({
            abi: vaultAbi,
            functionName: "deposit",
            args: [amount, safe],
          }),
        },
      ];
      await send(calls);
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, DEC)} USDC.` });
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
    if (!vault || withdrawProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      let data;
      if (all) {
        // Read the share balance just before sending, and redeem all of it.
        const shares = await client.readContract({
          address: vault,
          abi: vaultAbi,
          functionName: "balanceOf",
          args: [safe],
        });
        if (shares === 0n) {
          setMsg({ ok: false, text: "Nothing to withdraw in this vault." });
          return;
        }
        data = encodeFunctionData({
          abi: vaultAbi,
          functionName: "redeem",
          args: [shares, safe, safe],
        });
      } else {
        data = encodeFunctionData({
          abi: vaultAbi,
          functionName: "withdraw",
          args: [amount, safe, safe],
        });
      }
      await send([{ to: vault, data }]);
      setMsg({ ok: true, text: all ? "Withdrew your whole position." : `Withdrew ${formatUnits(amount, DEC)} USDC.` });
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const list = listQ.data ?? [];

  return (
    <div className="stack">
      <Net chainId={8453} />
      <p className="fine">
        USDC in your wallet <b data-test="wallet-balance">{formatUnits(have, DEC)} USDC</b>
      </p>

      {listQ.isPending && <Progress startedAt={t0} ms={4000} label="Loading vaults" />}
      {listQ.isError && <p className="err">{errText(listQ.error)}</p>}

      <h2>USDC vaults on Base</h2>
      {list.length === 0 && !listQ.isPending && (
        <p className="fine">No USDC vaults listed right now.</p>
      )}
      <Rows>
        {list.map((v) => (
          <Row
            key={v.address}
            title={v.name}
            sub={`${shortAddr(v.address)} · TVL ${v.tvl.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })}${v.curators ? ` · ${v.curators}` : ""}`}
            right={<b>{rateText(v.apy)}</b>}
            on={vault === v.address}
            onClick={() => pick(v.address)}
            data-test="vault"
            data-address={v.address}
          />
        ))}
      </Rows>

      {vault && (
        <>
          <h2>{picked?.name ?? shortAddr(vault)}</h2>
          <p className="fine">
            In this vault <b data-test="position">{formatUnits(pos, DEC)} USDC</b>
            <span className="fine"> ({posQ.data ? `${formatUnits(posQ.data.shares, DEC)} shares` : "loading"})</span>
          </p>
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
              setAmt(formatUnits(pos, DEC));
              setAll(true);
            }}
            data-test="amount"
          />
          {all && <p className="fine">Max: you will withdraw the whole position, leaving nothing behind.</p>}
          <div className="stack">
            <Go onClick={deposit} busy={busy} disabled={!!depositProblem} data-test="deposit">
              Deposit
            </Go>
            <White onClick={withdraw} data-test="withdraw">
              Withdraw
            </White>
          </div>
          {(depositProblem || withdrawProblem) && (
            <p className="fine">{depositProblem ?? withdrawProblem}</p>
          )}
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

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
import { Box, Gate, Go, Only, Result, Row, Rows, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const CHAIN_ID = 8453;
const DEC = 6;

type Client = ReturnType<typeof useClient>;

const vaultAbi = [
  { type: "function", name: "asset", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "convertToAssets",
    stateMutability: "view",
    inputs: [{ name: "shares", type: "uint256" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "deposit",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "redeem",
    stateMutability: "nonpayable",
    inputs: [
      { name: "shares", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
] as const;

const GRAPHQL = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;

type Vault = { address: Address; name: string; apy: number | null };

/** Biggest USDC vaults on Base — each address is checked on chain before it is listed. */
async function loadVaults(client: Client): Promise<Vault[]> {
  const res = await fetch("https://api.morpho.org/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: GRAPHQL, variables: { c: [CHAIN_ID], a: [USDC], n: 6 } }),
  });
  if (!res.ok) throw new Error(`Morpho API error ${res.status}`);
  const json = (await res.json()) as {
    data?: { vaults?: { items?: { address?: string; name?: string; state?: { netApy?: number | null } }[] } };
  };
  const items = json.data?.vaults?.items ?? [];
  const out: Vault[] = [];
  for (const it of items) {
    if (!it.address || !isAddress(it.address)) continue;
    const address = it.address as Address;
    try {
      const asset = await client.readContract({ address, abi: vaultAbi, functionName: "asset" });
      if (asset.toLowerCase() !== USDC.toLowerCase()) continue; // not a USDC vault
      out.push({ address, name: it.name ?? "Vault", apy: it.state?.netApy ?? null });
    } catch {
      continue; // not an ERC-4626 we can read, skip it
    }
  }
  return out;
}

function pct(apy: number | null): string {
  if (apy === null || !Number.isFinite(apy)) return "—";
  return `${(apy * 100).toFixed(2)}%`;
}

export default function App() {
  return (
    <Gate title="Morpho Earn">
      {({ address, chainId }) =>
        chainId === CHAIN_ID ? <Main safe={address} /> : <Only app="Morpho Earn" nets={[CHAIN_ID]} />
      }
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();

  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const vaults = useQuery({ queryKey: ["usdc-vaults", CHAIN_ID], queryFn: () => loadVaults(client), staleTime: 60_000 });

  const [picked, setPicked] = useState<Address | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false); // Max: withdraw the whole position, leave nothing behind
  const [busy, setBusy] = useState<"" | "deposit" | "withdraw">("");
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const vault = vaults.data?.find((v) => v.address === picked) ?? null;

  const pos = useQuery({
    queryKey: ["position", picked, safe],
    enabled: picked !== null,
    queryFn: async () => {
      if (!picked) throw new Error("No vault picked");
      const shares = await client.readContract({ address: picked, abi: vaultAbi, functionName: "balanceOf", args: [safe] });
      const assets = await client.readContract({ address: picked, abi: vaultAbi, functionName: "convertToAssets", args: [shares] });
      return { shares, assets };
    },
  });

  const have = usdc.data ?? 0n;
  const posAssets = pos.data?.assets ?? 0n;

  // string → bigint, no floats. Anything over 6 decimals is refused here.
  let amount = 0n;
  let amountErr: string | null = null;
  const typed = amt.trim();
  if (typed !== "") {
    try {
      amount = parseUnits(typed, DEC);
    } catch {
      amountErr = "Use a number with up to 6 decimals.";
    }
  }

  const depositProblem = !vault
    ? "Pick a vault."
    : amountErr
      ? amountErr
      : amount <= 0n
        ? "Enter an amount."
        : amount > have
          ? "Not enough USDC in the wallet."
          : null;

  const withdrawProblem = !vault
    ? "Pick a vault."
    : amountErr
      ? amountErr
      : all
        ? posAssets <= 0n
          ? "You have nothing deposited there."
          : null
        : amount <= 0n
          ? "Enter an amount."
          : amount > posAssets
            ? "More than you have in this vault."
            : null;

  function pick(a: Address) {
    if (a === picked) return;
    setPicked(a);
    setAll(false);
    setMsg(null);
  }

  async function refresh() {
    await Promise.all([usdc.refetch(), pos.refetch()]);
    void vaults.refetch();
  }

  async function deposit() {
    if (depositProblem || !vault) return;
    setBusy("deposit");
    setMsg(null);
    try {
      // approve this exact amount, then deposit — one signature
      await send([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [vault.address, amount] }) },
        { to: vault.address, data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, safe] }) },
      ]);
      setMsg({ ok: true, text: `Deposited ${typed} USDC into ${vault.name}.` });
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function withdraw() {
    if (withdrawProblem || !vault) return;
    setBusy("withdraw");
    setMsg(null);
    try {
      let call: Call;
      if (all) {
        // read the share balance right before sending, then redeem all of it
        const shares = await client.readContract({ address: vault.address, abi: vaultAbi, functionName: "balanceOf", args: [safe] });
        if (shares <= 0n) throw new Error("You have nothing deposited there.");
        call = { to: vault.address, data: encodeFunctionData({ abi: vaultAbi, functionName: "redeem", args: [shares, safe, safe] }) };
      } else {
        call = { to: vault.address, data: encodeFunctionData({ abi: vaultAbi, functionName: "withdraw", args: [amount, safe, safe] }) };
      }
      await send([call]);
      setMsg({ ok: true, text: all ? `Withdrew your whole position from ${vault.name}.` : `Withdrew ${typed} USDC from ${vault.name}.` });
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        You have <b data-test="wallet-balance">{formatUnits(have, DEC)} USDC</b>
      </p>

      <h2>Vaults</h2>
      {vaults.isPending && <p className="fine">Loading vaults…</p>}
      {vaults.isError && (
        <>
          <p className="err">Could not load the vault list.</p>
          <White onClick={() => vaults.refetch()} data-test="retry">
            Try again
          </White>
        </>
      )}
      {vaults.data && vaults.data.length === 0 && <p className="fine">No USDC vaults found.</p>}
      <Rows>
        {vaults.data?.map((v) => (
          <Row
            key={v.address}
            title={v.name}
            sub={`${pct(v.apy)} net APY`}
            right={picked === v.address && pos.data ? `${formatUnits(pos.data.assets, DEC)} USDC` : undefined}
            rightSub={picked === v.address ? "deposited" : undefined}
            on={picked === v.address}
            onClick={() => pick(v.address)}
            data-test="vault"
            data-address={v.address}
          />
        ))}
      </Rows>

      {vault && (
        <>
          <h2>{vault.name}</h2>
          <p className="fine">
            In this vault <b data-test="position">{formatUnits(posAssets, DEC)} USDC</b>
          </p>
          <p className="fine">Net APY {pct(vault.apy)}.</p>
        </>
      )}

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
          setAmt(formatUnits(posAssets, DEC));
          setAll(true);
        }}
        data-test="amount"
      />

      <Go onClick={deposit} busy={busy === "deposit"} disabled={!!depositProblem} data-test="deposit">
        Deposit
      </Go>
      <Go onClick={withdraw} busy={busy === "withdraw"} disabled={!!withdrawProblem} data-test="withdraw">
        Withdraw
      </Go>

      {(depositProblem || withdrawProblem) && <p className="fine">{vault ? depositProblem ?? withdrawProblem : "Pick a vault to start."}</p>}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

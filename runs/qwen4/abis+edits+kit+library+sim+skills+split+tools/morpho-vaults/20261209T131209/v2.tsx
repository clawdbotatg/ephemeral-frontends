import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { encodeFunctionData, erc20Abi, formatUnits, parseUnits, type Address } from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result, Rows, Row, White } from "./ui";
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

type Vault = { address: Address; name: string; apy: number | null };

const VAULT_QUERY = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;

export default function App() {
  return (
    <Gate title="USDC Vaults">
      {({ address, chainId }) => (chainId === 8453 ? <Main safe={address} /> : <Only app="USDC Vaults" nets={[8453]} />)}
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();
  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });

  const [vault, setVault] = useState<Address | null>(null);
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  // Vault list from Morpho's API, verified on chain (asset() must be USDC).
  const list = useQuery({
    queryKey: ["vaults", safe],
    queryFn: async () => {
      const res = await fetch("https://api.morpho.org/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: VAULT_QUERY, variables: { c: [8453], a: [USDC], n: 6 } }),
      });
      const json = await res.json();
      const items: { address: string; name: string; state?: { netApy: number | null } }[] = json?.data?.vaults?.items ?? [];
      const out: Vault[] = [];
      for (const it of items) {
        try {
          const asset = await client.readContract({ address: it.address as Address, abi: vaultAbi, functionName: "asset" });
          if (asset === USDC) out.push({ address: it.address as Address, name: it.name, apy: it.state?.netApy ?? null });
        } catch {
          // not a readable ERC-4626 or not USDC: skip
        }
      }
      return out;
    },
  });

  // Position in the picked vault: shares → USDC.
  const pos = useQuery({
    queryKey: ["position", vault, safe],
    enabled: vault !== null,
    queryFn: async () => {
      const shares = await client.readContract({ address: vault as Address, abi: vaultAbi, functionName: "balanceOf", args: [safe] });
      const assets = await client.readContract({ address: vault as Address, abi: vaultAbi, functionName: "convertToAssets", args: [shares] });
      return { shares, assets };
    },
  });

  const have = usdc.data ?? 0n;
  const position = pos.data?.assets ?? 0n;
  const shares = pos.data?.shares ?? 0n;

  let amount: bigint | undefined;
  try {
    amount = parseUnits(amt.trim(), 6); // string → bigint, never floats
  } catch {}

  const typed = amt.trim() !== "";
  const notEnoughWallet = amount !== undefined && amount > have;
  const notEnoughPosition = amount !== undefined && amount > position;
  const invalid = typed && (amount === undefined || amount === 0n);

  const depositProblem = !vault ? "Pick a vault." : invalid ? "Enter an amount." : notEnoughWallet ? "Not enough USDC in your wallet." : null;
  const withdrawProblem = !vault ? "Pick a vault." : invalid ? "Enter an amount." : notEnoughPosition ? "More than your position." : null;

  async function refresh() {
    await Promise.all([usdc.refetch(), pos.refetch()]);
  }

  async function deposit() {
    if (!vault || amount === undefined || depositProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      await send([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [vault, amount] }) },
        { to: vault, data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, safe] }) },
      ]);
      setMsg({ ok: true, text: `Deposited ${amt.trim()} USDC.` });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!vault || amount === undefined || withdrawProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      let call: Call;
      if (amount === position) {
        // Whole position: redeem every share (read just before signing) so nothing is left behind.
        const all = await client.readContract({ address: vault, abi: vaultAbi, functionName: "balanceOf", args: [safe] });
        call = { to: vault, data: encodeFunctionData({ abi: vaultAbi, functionName: "redeem", args: [all, safe, safe] }) };
      } else {
        call = { to: vault, data: encodeFunctionData({ abi: vaultAbi, functionName: "withdraw", args: [amount, safe, safe] }) };
      }
      await send([call]);
      setMsg({ ok: true, text: `Withdrew ${amt.trim()} USDC.` });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  function pick(v: Vault) {
    setVault(v.address);
    setAmt("");
    setMsg(null);
  }

  const selected = list.data?.find(v => v.address === vault);

  return (
    <div className="stack">
      <p className="fine">
        You have <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b> (≈ ${Number(formatUnits(have, 6)).toFixed(2)})
      </p>

      <h2>Vaults</h2>
      {list.isLoading && <p className="fine">Loading vaults…</p>}
      {list.isError && <p className="err">Could not load the vault list.</p>}
      <Rows>
        {(list.data ?? []).map(v => (
          <Row
            key={v.address}
            title={v.name}
            sub={v.address}
            right={v.apy !== null ? `${(v.apy * 100).toFixed(2)}%` : "—"}
            rightSub="APY"
            on={v.address === vault}
            onClick={() => pick(v)}
            data-test="vault"
            data-address={v.address}
          />
        ))}
      </Rows>

      {vault && (
        <>
          <p className="fine">
            In {selected?.name ?? "this vault"}: <b data-test="position">{formatUnits(position, 6)} USDC</b> (≈ ${Number(formatUnits(position, 6)).toFixed(2)})
          </p>
          <p className="fine">
            Yearly rate: <b data-test="rate">{selected?.apy !== null && selected?.apy !== undefined ? `${(selected.apy * 100).toFixed(2)}%` : "—"}</b>
          </p>

          <Box
            placeholder="0.00"
            inputMode="decimal"
            unit="USDC"
            value={amt}
            onChange={e => setAmt(e.target.value)}
            pill="Max"
            onPill={() => setAmt(formatUnits(position, 6))}
            data-test="amount"
          />

          {typed && (depositProblem || withdrawProblem) && (
            <p className="fine">{depositProblem ?? withdrawProblem}</p>
          )}

          <div style={{ display: "flex", gap: 12 }}>
            <Go onClick={deposit} busy={busy} disabled={!!depositProblem} data-test="deposit">
              Deposit
            </Go>
            <White onClick={withdraw} data-test="withdraw">
              Withdraw
            </White>
          </div>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { encodeFunctionData, erc20Abi, formatUnits, isAddress, parseAbi, parseUnits, type Address } from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result, Row, Rows } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals

const vaultAbi = parseAbi([
  "function asset() view returns (address)",
  "function balanceOf(address) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function deposit(uint256 assets, address receiver) returns (uint256)",
  "function withdraw(uint256 assets, address receiver, address owner) returns (uint256)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256)",
]);

const QUERY = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;

type Item = {
  address: string;
  name: string;
  state: { totalAssetsUsd: number | null; netApy: number | null; curators: { name: string }[] | null } | null;
};
type Vault = { address: Address; name: string; apy: number | null; curator: string };
type Msg = { ok: boolean; text?: string } | null;

function pct(x: number | null) {
  return x === null ? "—" : `${(x * 100).toFixed(2)}%`;
}

export default function App() {
  return (
    <Gate title="Morpho vaults">
      {({ address, chainId }) => (chainId === 8453 ? <Main safe={address} /> : <Only app="Morpho vaults" nets={[8453]} />)}
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();
  const wallet = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const [picked, setPicked] = useState<Address | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<Msg>(null);

  const list = useQuery({
    queryKey: ["morpho-vaults"],
    queryFn: async (): Promise<Vault[]> => {
      const c = client;
      if (!c) throw new Error("No wallet.");
      const res = await fetch("https://api.morpho.org/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: QUERY, variables: { c: [8453], a: [USDC], n: 6 } }),
      });
      const items = (await res.json()).data.vaults.items as Item[];
      const out: Vault[] = [];
      await Promise.all(
        items.map(async it => {
          if (!isAddress(it.address)) return;
          try {
            const asset = await c.readContract({ address: it.address, abi: vaultAbi, functionName: "asset" });
            if (asset.toLowerCase() !== USDC.toLowerCase()) return;
          } catch {
            return;
          }
          out.push({
            address: it.address,
            name: it.name,
            apy: typeof it.state?.netApy === "number" ? it.state.netApy : null,
            curator: (it.state?.curators ?? []).map(x => x.name).join(", "),
          });
        }),
      );
      // keep the API's order (biggest first)
      const order = items.map(i => i.address);
      return out.sort((a, b) => order.indexOf(a.address) - order.indexOf(b.address));
    },
  });

  const pos = useQuery({
    queryKey: ["morpho-pos", picked, safe],
    enabled: !!picked,
    queryFn: async () => {
      const c = client;
      if (!c || !picked) throw new Error("No wallet.");
      const shares = await c.readContract({ address: picked, abi: vaultAbi, functionName: "balanceOf", args: [safe] });
      if (shares === 0n) return 0n;
      return c.readContract({ address: picked, abi: vaultAbi, functionName: "convertToAssets", args: [shares] });
    },
  });

  let amount = 0n;
  try {
    amount = parseUnits(amt.trim(), 6);
  } catch {}
  const have = wallet.data ?? 0n;
  const position = pos.data ?? 0n;
  const canDeposit = !!picked && amount > 0n && amount <= have;
  const canWithdraw = !!picked && position > 0n && amount > 0n && (all || amount <= position);

  async function run(kind: "deposit" | "withdraw") {
    if (!picked) return;
    setBusy(kind);
    setMsg(null);
    try {
      let calls: Call[];
      if (kind === "deposit") {
        calls = [
          { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [picked, amount] }) },
          { to: picked, data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, safe] }) },
        ];
      } else if (all) {
        const c = client;
        if (!c) throw new Error("No wallet.");
        const shares = await c.readContract({ address: picked, abi: vaultAbi, functionName: "balanceOf", args: [safe] });
        if (shares === 0n) throw new Error("Nothing to withdraw.");
        calls = [{ to: picked, data: encodeFunctionData({ abi: vaultAbi, functionName: "redeem", args: [shares, safe, safe] }) }];
      } else {
        calls = [{ to: picked, data: encodeFunctionData({ abi: vaultAbi, functionName: "withdraw", args: [amount, safe, safe] }) }];
      }
      await send(calls);
      setMsg({ ok: true, text: kind === "deposit" ? `Deposited ${amt.trim()} USDC.` : all ? "Withdrew everything." : `Withdrew ${amt.trim()} USDC.` });
      setAmt("");
      setAll(false);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      await Promise.all([wallet.refetch(), pos.refetch(), list.refetch()]);
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        In your wallet <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>
      {list.isLoading && <p className="fine">Loading vaults…</p>}
      {list.isError && <p className="err">Could not load the vaults.</p>}
      {list.data && list.data.length === 0 && <p className="fine">No vaults found.</p>}
      <Rows>
        {(list.data ?? []).map(v => (
          <Row
            key={v.address}
            title={v.name}
            sub={v.curator}
            right={pct(v.apy)}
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
      {picked && (
        <>
          <p className="fine">
            In this vault <b data-test="position">{pos.data !== undefined ? `${formatUnits(position, 6)} USDC` : "…"}</b>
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
            onPill={() => {
              setAmt(formatUnits(position, 6));
              setAll(true);
            }}
            data-test="amount"
          />
          {amount > 0n && !canDeposit && !canWithdraw && <p className="fine">Not enough USDC.</p>}
          <Go onClick={() => run("deposit")} busy={busy === "deposit"} disabled={!canDeposit || busy !== null} data-test="deposit">
            Deposit
          </Go>
          <Go onClick={() => run("withdraw")} busy={busy === "withdraw"} disabled={!canWithdraw || busy !== null} data-test="withdraw">
            Withdraw
          </Go>
        </>
      )}
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

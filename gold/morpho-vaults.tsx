import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, getAddress, isAddress, parseAbi, parseUnits, type Address } from "viem";
import { useQuery } from "@tanstack/react-query";
import { useReadContract, useReadContracts } from "wagmi";
import { Box, Gate, Go, Only, Result, Row, Rows, White } from "./ui";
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

type Item = { address: string; name: string; state: { totalAssetsUsd: number | null; netApy: number | null; curators: { name: string }[] | null } | null };

const QUERY = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;

async function fetchVaults(): Promise<Item[]> {
  const res = await fetch("https://api.morpho.org/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: QUERY, variables: { c: [8453], a: [USDC], n: 6 } }),
  });
  if (!res.ok) throw new Error("Morpho's list did not load.");
  const items = (await res.json())?.data?.vaults?.items as Item[] | undefined;
  if (!items) throw new Error("Morpho's list did not load.");
  return items.filter(v => isAddress(v.address));
}

const usd = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n).toLocaleString("en-US")}`);

export default function App() {
  return <Gate title="Morpho vaults">{({ address, chainId }) => (chainId === 8453 ? <Vaults safe={address} /> : <Only app="Morpho vaults" nets={[8453]} />)}</Gate>;
}

function Vaults({ safe }: { safe: Address }) {
  const client = useClient();
  const list = useQuery({ queryKey: ["morpho-usdc-vaults"], queryFn: fetchVaults });
  const items = list.data ?? [];
  // the API is not trusted: each vault says on chain what coin it holds
  const assets = useReadContracts({
    contracts: items.map(v => ({ address: getAddress(v.address), abi: vaultAbi, functionName: "asset" }) as const),
    query: { enabled: items.length > 0 },
  });
  const vaults = items.filter((_, i) => {
    const a = assets.data?.[i]?.result;
    return typeof a === "string" && a.toLowerCase() === USDC.toLowerCase();
  });

  const [picked, setPicked] = useState<Address | null>(null);
  const wallet = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const shares = useReadContract({ address: picked ?? undefined, abi: vaultAbi, functionName: "balanceOf", args: [safe], query: { enabled: !!picked } });
  const position = useReadContract({
    address: picked ?? undefined,
    abi: vaultAbi,
    functionName: "convertToAssets",
    args: [shares.data ?? 0n],
    query: { enabled: !!picked && shares.data !== undefined },
  });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false); // Max was pressed: take every share out
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let amount = 0n;
  try {
    amount = parseUnits(amt.trim(), 6); // string → bigint, no floats
  } catch {}
  const have = wallet.data ?? 0n;
  const pos = position.data ?? 0n;
  const noDeposit = amount <= 0n ? "Enter an amount." : amount > have ? "Not enough USDC in the wallet." : null;
  const noWithdraw = all ? (pos <= 0n ? "Nothing in this vault." : null) : amount <= 0n ? "Enter an amount." : amount > pos ? "More than you have in this vault." : null;

  function pick(v: Address) {
    if (busy) return;
    setPicked(v);
    setAmt("");
    setAll(false);
    setMsg(null);
  }

  async function go(kind: "deposit" | "withdraw") {
    if (!picked) return;
    const vault = picked;
    setBusy(kind);
    setMsg(null);
    try {
      let calls: Call[];
      if (kind === "deposit") {
        calls = [
          { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [vault, amount] }) },
          { to: vault, data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, safe] }) },
        ];
      } else if (all) {
        // every share, read now: interest since the page loaded comes out too
        const s = await client.readContract({ address: vault, abi: vaultAbi, functionName: "balanceOf", args: [safe] });
        if (s <= 0n) throw new Error("Nothing in this vault.");
        calls = [{ to: vault, data: encodeFunctionData({ abi: vaultAbi, functionName: "redeem", args: [s, safe, safe] }) }];
      } else {
        calls = [{ to: vault, data: encodeFunctionData({ abi: vaultAbi, functionName: "withdraw", args: [amount, safe, safe] }) }];
      }
      await send(calls);
      setMsg({ ok: true, text: kind === "deposit" ? `Deposited ${amt} USDC.` : all ? "Withdrew everything." : `Withdrew ${amt} USDC.` });
      setAmt("");
      setAll(false);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      await Promise.all([wallet.refetch(), shares.refetch()]).catch(() => {});
      await position.refetch().catch(() => {});
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        In your wallet: <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>

      {list.isError ? (
        <p className="err">Morpho's list did not load.</p>
      ) : list.isPending || (items.length > 0 && assets.isPending) ? (
        <p className="fine">Loading vaults…</p>
      ) : vaults.length === 0 ? (
        <p className="fine">No USDC vaults found.</p>
      ) : (
        <Rows>
          {vaults.map(v => {
            const a = getAddress(v.address);
            const s = v.state;
            return (
              <Row
                key={a}
                data-test="vault"
                data-address={a}
                title={v.name}
                sub={s?.curators?.map(c => c.name).join(", ") || undefined}
                right={`${((s?.netApy ?? 0) * 100).toFixed(2)}%`}
                rightSub={s?.totalAssetsUsd ? usd(s.totalAssetsUsd) : undefined}
                on={a === picked}
                onClick={() => pick(a)}
              />
            );
          })}
        </Rows>
      )}

      {picked && (
        <>
          <p className="fine">
            In this vault: <b data-test="position">{formatUnits(pos, 6)} USDC</b>
          </p>
          <Box
            placeholder="0.00"
            inputMode="decimal"
            unit="USDC"
            value={amt}
            onChange={e => (setAmt(e.target.value), setAll(false))}
            pill="Max"
            pillOff={!!busy || pos <= 0n}
            onPill={() => (setAmt(formatUnits(pos, 6)), setAll(true))}
            data-test="amount"
          />
          {amt && noDeposit && noWithdraw && <p className="fine">{noDeposit === noWithdraw ? noDeposit : `${noDeposit} ${noWithdraw}`}</p>}
          <Go onClick={() => go("deposit")} busy={busy === "deposit"} disabled={!!busy || !!noDeposit} data-test="deposit">
            Deposit
          </Go>
          <White onClick={() => go("withdraw")} disabled={!!busy || !!noWithdraw} data-test="withdraw">
            Withdraw
          </White>
        </>
      )}
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

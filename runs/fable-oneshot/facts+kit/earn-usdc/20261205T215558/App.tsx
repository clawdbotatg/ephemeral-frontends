import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { encodeFunctionData, erc20Abi, formatUnits, isAddress, maxUint256, parseAbi, parseUnits, type Address } from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result, Row, Rows } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB";
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F";

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function getReserveData(address) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))",
]);
const cometAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function supply(address asset, uint256 amount)",
  "function withdraw(address asset, uint256 amount)",
  "function getUtilization() view returns (uint256)",
  "function getSupplyRate(uint256 utilization) view returns (uint64)",
]);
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
type Source =
  | { id: "aave"; kind: "aave"; name: string; sub: string; rate: number | null }
  | { id: "compound"; kind: "compound"; name: string; sub: string; rate: number | null }
  | { id: string; kind: "morpho"; vault: Address; name: string; sub: string; rate: number | null };
type Msg = { ok: boolean; text?: string } | null;

function pct(x: number | null) {
  return x === null ? "—" : `${(x * 100).toFixed(2)}%`;
}

export default function App() {
  return (
    <Gate title="Earn on USDC">
      {({ address, chainId }) => (chainId === 8453 ? <Main safe={address} /> : <Only app="Earn on USDC" nets={[8453]} />)}
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();
  const wallet = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<Msg>(null);

  const list = useQuery({
    queryKey: ["earn-sources"],
    queryFn: async (): Promise<Source[]> => {
      const c = client;
      if (!c) throw new Error("No wallet.");

      const aave = (async (): Promise<Source> => {
        let rate: number | null = null;
        try {
          const d = await c.readContract({ address: POOL, abi: poolAbi, functionName: "getReserveData", args: [USDC] });
          rate = Number(d[2]) / 1e27;
        } catch {}
        return { id: "aave", kind: "aave", name: "Aave", sub: "Aave v3", rate };
      })();

      const compound = (async (): Promise<Source> => {
        let rate: number | null = null;
        try {
          const util = await c.readContract({ address: COMET, abi: cometAbi, functionName: "getUtilization" });
          const r = await c.readContract({ address: COMET, abi: cometAbi, functionName: "getSupplyRate", args: [util] });
          rate = (Number(r) / 1e18) * 31_536_000;
        } catch {}
        return { id: "compound", kind: "compound", name: "Compound", sub: "Compound v3", rate };
      })();

      const morpho = (async (): Promise<Source[]> => {
        try {
          const res = await fetch("https://api.morpho.org/graphql", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ query: QUERY, variables: { c: [8453], a: [USDC], n: 6 } }),
          });
          const items = (await res.json()).data.vaults.items as Item[];
          const checked = await Promise.all(
            items.map(async (it): Promise<Source | null> => {
              const addr = it.address;
              if (!isAddress(addr)) return null;
              try {
                const asset = await c.readContract({ address: addr, abi: vaultAbi, functionName: "asset" });
                if (asset.toLowerCase() !== USDC.toLowerCase()) return null;
              } catch {
                return null;
              }
              const curator = (it.state?.curators ?? []).map(x => x.name).join(", ");
              return {
                id: addr,
                kind: "morpho",
                vault: addr,
                name: it.name,
                sub: curator ? `Morpho · ${curator}` : "Morpho",
                rate: typeof it.state?.netApy === "number" ? it.state.netApy : null,
              };
            }),
          );
          return checked.filter((x): x is Source => x !== null);
        } catch {
          return [];
        }
      })();

      const [a, co, m] = await Promise.all([aave, compound, morpho]);
      return [a, co, ...m].sort((x, y) => (y.rate ?? -1) - (x.rate ?? -1));
    },
  });

  const picked = (list.data ?? []).find(s => s.id === pickedId) ?? null;

  const pos = useQuery({
    queryKey: ["earn-pos", pickedId, safe],
    enabled: !!picked,
    queryFn: async () => {
      const c = client;
      if (!c || !picked) throw new Error("No wallet.");
      if (picked.kind === "aave") return c.readContract({ address: AUSDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
      if (picked.kind === "compound") return c.readContract({ address: COMET, abi: cometAbi, functionName: "balanceOf", args: [safe] });
      const shares = await c.readContract({ address: picked.vault, abi: vaultAbi, functionName: "balanceOf", args: [safe] });
      if (shares === 0n) return 0n;
      return c.readContract({ address: picked.vault, abi: vaultAbi, functionName: "convertToAssets", args: [shares] });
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
      const approve = (spender: Address): Call => ({
        to: USDC,
        data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }),
      });
      let calls: Call[];
      if (picked.kind === "aave") {
        calls =
          kind === "deposit"
            ? [approve(POOL), { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [USDC, amount, safe, 0] }) }]
            : [{ to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [USDC, all ? maxUint256 : amount, safe] }) }];
      } else if (picked.kind === "compound") {
        calls =
          kind === "deposit"
            ? [approve(COMET), { to: COMET, data: encodeFunctionData({ abi: cometAbi, functionName: "supply", args: [USDC, amount] }) }]
            : [{ to: COMET, data: encodeFunctionData({ abi: cometAbi, functionName: "withdraw", args: [USDC, all ? maxUint256 : amount] }) }];
      } else {
        const vault = picked.vault;
        if (kind === "deposit") {
          calls = [approve(vault), { to: vault, data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, safe] }) }];
        } else if (all) {
          const c = client;
          if (!c) throw new Error("No wallet.");
          const shares = await c.readContract({ address: vault, abi: vaultAbi, functionName: "balanceOf", args: [safe] });
          if (shares === 0n) throw new Error("Nothing to withdraw.");
          calls = [{ to: vault, data: encodeFunctionData({ abi: vaultAbi, functionName: "redeem", args: [shares, safe, safe] }) }];
        } else {
          calls = [{ to: vault, data: encodeFunctionData({ abi: vaultAbi, functionName: "withdraw", args: [amount, safe, safe] }) }];
        }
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
      {list.isLoading && <p className="fine">Loading rates…</p>}
      {list.isError && <p className="err">Could not load the rates.</p>}
      <Rows>
        {(list.data ?? []).map(s => (
          <Row
            key={s.id}
            title={s.name}
            sub={s.sub}
            right={pct(s.rate)}
            on={pickedId === s.id}
            onClick={() => {
              setPickedId(s.id);
              setAmt("");
              setAll(false);
              setMsg(null);
            }}
            data-test="source"
            data-id={s.id}
          />
        ))}
      </Rows>
      {picked && (
        <>
          <p className="fine">
            In {picked.name} <b data-test="position">{pos.data !== undefined ? `${formatUnits(position, 6)} USDC` : "…"}</b>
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

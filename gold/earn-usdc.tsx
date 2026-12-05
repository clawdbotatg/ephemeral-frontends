import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { encodeFunctionData, erc20Abi, formatUnits, getAddress, isAddress, maxUint256, parseAbi, parseUnits, type Address, type PublicClient } from "viem";
import { Box, Gate, Go, Only, Result, Row, Rows, White, fmtUsd } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB";
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F";

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function getReserveData(address asset) view returns ((uint256 configuration, uint128 liquidityIndex, uint128 currentLiquidityRate, uint128 variableBorrowIndex, uint128 currentVariableBorrowRate, uint128 currentStableBorrowRate, uint40 lastUpdateTimestamp, uint16 id, address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress, address interestRateStrategyAddress, uint128 accruedToTreasury, uint128 unbacked, uint128 isolationModeTotalDebt))",
]);
const cometAbi = parseAbi([
  "function supply(address asset, uint256 amount)",
  "function withdraw(address asset, uint256 amount)",
  "function balanceOf(address) view returns (uint256)",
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

type Source = { id: string; kind: "aave" | "compound" | "morpho"; name: string; sub: string; rate: number; vault?: Address };
type Msg = { ok: boolean; text?: string } | null;

const MORPHO_QUERY = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;

async function morphoVaults(client: PublicClient): Promise<Source[]> {
  const res = await fetch("https://api.morpho.org/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: MORPHO_QUERY, variables: { c: [8453], a: [USDC], n: 6 } }),
  });
  const items: { address: string; name: string; state: { totalAssetsUsd: number | null; netApy: number | null; curators: { name: string }[] | null } | null }[] = (await res.json()).data.vaults.items;
  const out = await Promise.all(
    items.map(async (v): Promise<Source | null> => {
      if (!isAddress(v.address) || typeof v.state?.netApy !== "number") return null;
      const vault = getAddress(v.address);
      // the API is not the chain: keep a vault only if it really holds USDC
      const asset = await client.readContract({ address: vault, abi: vaultAbi, functionName: "asset" }).catch(() => null);
      if (!asset || asset.toLowerCase() !== USDC.toLowerCase()) return null;
      const curator = v.state.curators?.[0]?.name;
      const size = v.state.totalAssetsUsd ? ` · ${fmtUsd(v.state.totalAssetsUsd)}` : "";
      return { id: vault, kind: "morpho", name: v.name, sub: `Morpho${curator ? ` · ${curator}` : ""}${size}`, rate: v.state.netApy, vault };
    }),
  );
  return out.filter((s): s is Source => !!s);
}

async function loadSources(client: PublicClient): Promise<Source[]> {
  const aave = client.readContract({ address: POOL, abi: poolAbi, functionName: "getReserveData", args: [USDC] }).then(d => Number(d.currentLiquidityRate) / 1e27);
  const comp = client
    .readContract({ address: COMET, abi: cometAbi, functionName: "getUtilization" })
    .then(u => client.readContract({ address: COMET, abi: cometAbi, functionName: "getSupplyRate", args: [u] }))
    .then(r => (Number(r) / 1e18) * 31_536_000);
  const morpho = morphoVaults(client).catch(() => [] as Source[]); // Morpho's API down: Aave and Compound still list
  const [a, c, m] = await Promise.all([aave, comp, morpho]);
  const list: Source[] = [{ id: "aave", kind: "aave", name: "Aave", sub: "Aave v3", rate: a }, { id: "compound", kind: "compound", name: "Compound", sub: "Compound v3", rate: c }, ...m];
  return list.sort((x, y) => y.rate - x.rate);
}

/** What the wallet has in one place: USDC, and for a vault its shares too (needed to take everything out). */
async function loadPosition(client: PublicClient, s: Source, safe: Address): Promise<{ assets: bigint; shares: bigint }> {
  if (s.kind === "aave") return { assets: await client.readContract({ address: AUSDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] }), shares: 0n };
  if (s.kind === "compound") return { assets: await client.readContract({ address: COMET, abi: cometAbi, functionName: "balanceOf", args: [safe] }), shares: 0n };
  const shares = await client.readContract({ address: s.vault!, abi: vaultAbi, functionName: "balanceOf", args: [safe] });
  const assets = shares > 0n ? await client.readContract({ address: s.vault!, abi: vaultAbi, functionName: "convertToAssets", args: [shares] }) : 0n;
  return { assets, shares };
}

const pct = (r: number) => `${(r * 100).toFixed(2)}%`;

export default function App() {
  return <Gate title="Earn on USDC">{({ address, chainId }) => (chainId === 8453 ? <Earn safe={address} /> : <Only app="Earn on USDC" nets={[8453]} />)}</Gate>;
}

function Earn({ safe }: { safe: Address }) {
  const client = useClient();
  const sources = useQuery({ queryKey: ["sources"], queryFn: () => loadSources(client) });
  const wallet = useQuery({ queryKey: ["usdc", safe], queryFn: () => client.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] }) });
  const [pickedId, setPickedId] = useState<string | null>(null);
  const picked = sources.data?.find(s => s.id === pickedId) ?? null;
  const position = useQuery({ queryKey: ["position", pickedId, safe], queryFn: () => loadPosition(client, picked!, safe), enabled: !!picked });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false); // Max was pressed: withdraw everything, whatever it has grown to
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<Msg>(null);

  let amount = 0n;
  try {
    amount = parseUnits(amt, 6); // string → bigint, no floats
  } catch {}
  const have = wallet.data ?? 0n;
  const pos = position.data?.assets ?? 0n;
  const shares = position.data?.shares ?? 0n;

  function pick(id: string) {
    if (id === pickedId) return; // never locked while a transaction is out: the buttons are, the list is not
    setPickedId(id);
    setAmt("");
    setAll(false);
    setMsg(null);
  }

  async function go(kind: "deposit" | "withdraw") {
    if (!picked) return;
    const s = picked;
    let calls: Call[];
    if (kind === "deposit") {
      const spender = s.kind === "aave" ? POOL : s.kind === "compound" ? COMET : s.vault!;
      const deposit =
        s.kind === "aave"
          ? encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [USDC, amount, safe, 0] })
          : s.kind === "compound"
            ? encodeFunctionData({ abi: cometAbi, functionName: "supply", args: [USDC, amount] })
            : encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, safe] });
      calls = [
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }) },
        { to: spender, data: deposit },
      ];
    } else if (s.kind === "aave") {
      calls = [{ to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [USDC, all ? maxUint256 : amount, safe] }) }];
    } else if (s.kind === "compound") {
      calls = [{ to: COMET, data: encodeFunctionData({ abi: cometAbi, functionName: "withdraw", args: [USDC, all ? maxUint256 : amount] }) }];
    } else {
      calls = [
        {
          to: s.vault!,
          data: all ? encodeFunctionData({ abi: vaultAbi, functionName: "redeem", args: [shares, safe, safe] }) : encodeFunctionData({ abi: vaultAbi, functionName: "withdraw", args: [amount, safe, safe] }),
        },
      ];
    }
    setBusy(kind);
    setMsg(null);
    try {
      await send(calls);
      setMsg({ ok: true, text: kind === "deposit" ? `Deposited ${amt} USDC into ${s.name}.` : all ? `Withdrew everything from ${s.name}.` : `Withdrew ${amt} USDC from ${s.name}.` });
      setAmt("");
      setAll(false);
      await Promise.all([wallet.refetch(), position.refetch(), sources.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  const ready = !!picked && position.isSuccess && wallet.isSuccess;
  const depositOff = !ready || !!busy || amount <= 0n || amount > have;
  const withdrawOff = !ready || !!busy || amount <= 0n || pos <= 0n || (!all && amount > pos);
  const hint = !picked || amount <= 0n ? null : amount > have && amount > pos && !all ? "Not enough USDC." : null;

  return (
    <div className="stack">
      <p className="fine">
        In your wallet: <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>
      {sources.isPending && <p className="fine">Finding the best rates…</p>}
      {sources.isError && (
        <>
          <p className="err">Could not load the rates.</p>
          <White onClick={() => void sources.refetch()}>Try again</White>
        </>
      )}
      {sources.data && (
        <Rows>
          {sources.data.map(s => (
            <Row key={s.id} title={s.name} sub={s.sub} right={pct(s.rate)} rightSub="a year" on={s.id === pickedId} onClick={() => pick(s.id)} data-test="source" data-id={s.id} />
          ))}
        </Rows>
      )}
      {picked && (
        <>
          <p className="fine">
            In {picked.name}: <b data-test="position">{formatUnits(pos, 6)} USDC</b>
          </p>
          <Box
            placeholder="0.00"
            inputMode="decimal"
            unit="USDC"
            value={amt}
            onChange={e => (setAmt(e.target.value), setAll(false))}
            pill="Max"
            onPill={() => (setAmt(formatUnits(pos, 6)), setAll(pos > 0n))}
            pillOff={!ready || pos <= 0n}
            data-test="amount"
          />
          {hint && <p className="fine">{hint}</p>}
          <Go onClick={() => go("deposit")} busy={busy === "deposit"} disabled={depositOff} data-test="deposit">
            Deposit
          </Go>
          <White onClick={() => go("withdraw")} disabled={withdrawOff} data-test="withdraw">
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

import { useEffect, useMemo, useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, maxUint256, parseAbi, type Address, type Hex } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, KV, Net, Only, Result, Row, Rows, White, fmtUsd } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

/* ---- contracts (Base, chain 8453) ---- */
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 dec
const AAVE_POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aUSDC, 6 dec
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F"; // Compound v3 USDC
const ETH_USD: Address = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70";

const aaveAbi = parseAbi([
  "function getReserveData(address asset) view returns ((uint256 configuration, uint128 totalATokenBalance, uint128 totalStableDebt, uint128 totalVariableDebt, uint256 liquidityRate, uint256 variableBorrowRate, uint256 stableBorrowRate, uint256 averageStableBorrowRate, uint40 liquidityIndex, uint40 variableBorrowIndex, uint40 lastUpdateTimestamp, address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress, address interestRateStrategyAddress, uint128 accruedToTreasury, uint128 unbacked, uint128 synthUnbacked))",
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to)",
]);

const cometAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function getUtilization() view returns (uint256)",
  "function getSupplyRate(uint256 utilization) view returns (uint256)",
  "function supply(address asset, uint256 amount)",
  "function withdraw(address asset, uint256 amount)",
]);

const vaultAbi = parseAbi([
  "function asset() view returns (address)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function convertToAssets(uint256) view returns (uint256)",
  "function deposit(uint256 assets, address receiver) returns (uint256)",
  "function withdraw(uint256 assets, address receiver, address owner)",
  "function redeem(uint256 shares, address receiver, address owner)",
]);

const feedAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

/* ---- helpers ---- */
const SEC_PER_YEAR = 31_536_000;

/** string -> 6-decimal bigint. Never touches a float. */
function parseUsd(s: string): bigint | null {
  const t = s.trim();
  if (t === "" || !/^\d*\.?\d*$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  const w = whole === "" ? "0" : whole;
  const f = (frac + "000000").slice(0, 6);
  return BigInt(w) * 1_000_000n + BigInt(f);
}
const pct = (f: number | null) => (f === null || !isFinite(f) ? "—" : `${(f * 100).toFixed(2)}%`);

type Vault = { address: Address; name: string; tvl: number | null; apy: number | null };
type RowItem = { id: string; name: string; sub: string; apy: number | null };

export default function App() {
  return (
    <Gate title="Best USDC yield on Base">
      {({ address, chainId }) => (chainId === 8453 ? <Main safe={address} chainId={chainId} /> : <Only app="Best USDC yield" nets={[8453]} />)}
    </Gate>
  );
}

function Main({ safe, chainId }: { safe: Address; chainId: number }) {
  const client = useClient();

  const [sel, setSel] = useState<string>("aave");
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  /* ---- reads ---- */
  const bal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const eth = useBalance({ address: safe });
  const feed = useReadContract({ address: ETH_USD, abi: feedAbi, functionName: "latestRoundData" });

  const aaveApr = useQuery({
    queryKey: ["aave-apr", chainId],
    queryFn: async () => {
      const d = (await client.readContract({ address: AAVE_POOL, abi: aaveAbi, functionName: "getReserveData", args: [USDC] })) as readonly unknown[];
      const rate = d[2] as bigint; // currentLiquidityRate, ray
      return Number(rate) / 1e27; // -> yearly fraction (0.0724 = 7.24%)
    },
  });

  const compApr = useQuery({
    queryKey: ["compound-apr", chainId],
    queryFn: async () => {
      const u = (await client.readContract({ address: COMET, abi: cometAbi, functionName: "getUtilization" })) as bigint;
      const r = (await client.readContract({ address: COMET, abi: cometAbi, functionName: "getSupplyRate", args: [u] })) as bigint;
      return (Number(r) * SEC_PER_YEAR) / 1e18; // per-second, 18 dec -> yearly fraction
    },
  });

  const vaults = useQuery({
    queryKey: ["morpho-usdc-vaults", chainId],
    queryFn: async (): Promise<{ items: Vault[]; error: string | null }> => {
      const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy}}}}`;
      let json: any;
      try {
        const res = await fetch("https://api.morpho.org/graphql", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        json = await res.json();
      } catch {
        return { items: [], error: "Morpho list unavailable — showing Aave and Compound only." };
      }
      const raw = json?.data?.vaults?.items as any[] | undefined;
      if (!Array.isArray(raw)) return { items: [], error: "Morpho list unavailable — showing Aave and Compound only." };
      const items: Vault[] = [];
      for (const it of raw) {
        const addr: unknown = it?.address;
        if (typeof addr !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(addr)) continue;
        const vaddr = addr as Address;
        let isUsdc = false;
        try {
          const asset = (await client.readContract({ address: vaddr, abi: vaultAbi, functionName: "asset" })) as Address;
          isUsdc = asset.toLowerCase() === USDC.toLowerCase();
        } catch {
          isUsdc = false;
        }
        if (!isUsdc) continue; // never trust the API address without the on-chain check
        const apy: unknown = it?.state?.netApy;
        items.push({
          address: vaddr,
          name: typeof it?.name === "string" && it.name ? it.name : `Morpho vault ${vaddr.slice(0, 6)}…${vaddr.slice(-4)}`,
          tvl: typeof it?.state?.totalAssetsUsd === "number" ? it.state.totalAssetsUsd : null,
          apy: typeof apy === "number" ? apy : null,
        });
      }
      return { items, error: items.length ? null : "No live Morpho USDC vault found." };
    },
  });

  const vaultList = vaults.data?.items ?? [];
  const vaultError = vaults.data?.error ?? null;

  /* position in the picked place (assets, 6 dec) + shares */
  const pos = useQuery({
    queryKey: ["position", sel, safe, chainId],
    enabled: !!sel,
    queryFn: async () => {
      if (sel === "aave" || sel === "compound") {
        const token = sel === "aave" ? AUSDC : COMET;
        const v = (await client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [safe] })) as bigint;
        return { assets: v, shares: v };
      }
      const v = (await client.readContract({ address: sel as Address, abi: vaultAbi, functionName: "balanceOf", args: [safe] })) as bigint;
      const a = (await client.readContract({ address: sel as Address, abi: vaultAbi, functionName: "convertToAssets", args: [v] })) as bigint;
      return { assets: a, shares: v };
    },
  });

  /* ---- rows, best rate first ---- */
  const rows: RowItem[] = useMemo(() => {
    const out: RowItem[] = [
      { id: "aave", name: "Aave v3", sub: `aUSDC · ${AAVE_POOL.slice(0, 6)}…${AAVE_POOL.slice(-4)}`, apy: aaveApr.data ?? null },
      { id: "compound", name: "Compound v3 (USDC)", sub: `cUSDCv3 · ${COMET.slice(0, 6)}…${COMET.slice(-4)}`, apy: compApr.data ?? null },
    ];
    for (const v of vaultList)
      out.push({ id: v.address, name: v.name, sub: `Morpho vault · TVL ${v.tvl === null ? "—" : fmtUsd(v.tvl)}`, apy: v.apy });
    return out.sort((a, b) => {
      if (a.apy === null && b.apy === null) return 0;
      if (a.apy === null) return 1;
      if (b.apy === null) return -1;
      return b.apy - a.apy;
    });
  }, [aaveApr.data, compApr.data, vaultList]);

  const row = rows.find((r) => r.id === sel);
  const have = bal.data ?? 0n;
  const position = pos.data?.assets ?? 0n;
  const shares = pos.data?.shares ?? 0n;
  const typed = parseUsd(amt);
  const ethPrice = feed.data ? Number(feed.data[1]) / 1e8 : null;
  const ethBal = eth.data?.value ?? 0n;
  const usdcValue = Number(formatUnits(have, 6));
  const ethValue = ethPrice === null ? null : Number(formatUnits(ethBal, 18)) * ethPrice;

  // reset the amount when the picked place changes
  useEffect(() => {
    setAmt("");
    setAll(false);
    setMsg(null);
  }, [sel]);

  const depositProblem =
    typed === null || typed === 0n ? (amt ? "Enter a number." : "Enter an amount.") : typed > have ? `Not enough USDC — you have ${formatUnits(have, 6)}.` : null;

  const withdrawProblem =
    position === 0n
      ? "Nothing deposited here yet."
      : !all
      ? typed === null || typed === 0n
        ? "Enter an amount."
        : typed > position
        ? `More than your ${formatUnits(position, 6)} USDC here.`
        : null
      : null;

  const problem = position > 0n && all ? withdrawProblem : depositProblem;

  async function deposit() {
    if (!sel || typed === null || typed <= 0n || depositProblem) return;
    setBusy("deposit");
    setMsg(null);
    const amount = all ? position : typed; // Max sends the full position
    try {
      const place: Address = sel === "aave" ? AAVE_POOL : sel === "compound" ? COMET : (sel as Address);
      const last: Hex =
        sel === "aave"
          ? encodeFunctionData({ abi: aaveAbi, functionName: "supply", args: [USDC, amount, safe, 0] })
          : sel === "compound"
          ? encodeFunctionData({ abi: cometAbi, functionName: "supply", args: [USDC, amount] })
          : encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, safe] });
      const calls: Call[] = [
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [place, amount] }) }, // exact amount, never unlimited
        { to: place, data: last },
      ];
      await send(calls);
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, 6)} USDC.` });
      setAmt("");
      setAll(false);
      await Promise.all([bal.refetch(), pos.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function withdraw() {
    if (!sel || withdrawProblem) return;
    setBusy("withdraw");
    setMsg(null);
    try {
      let to: Address;
      let data: Hex;
      if (sel === "aave") {
        to = AAVE_POOL;
        data = encodeFunctionData({ abi: aaveAbi, functionName: "withdraw", args: [USDC, all ? maxUint256 : (typed as bigint), safe] });
      } else if (sel === "compound") {
        to = COMET;
        data = encodeFunctionData({ abi: cometAbi, functionName: "withdraw", args: [USDC, all ? maxUint256 : (typed as bigint)] });
      } else {
        to = sel as Address;
        if (all) {
          // redeem every share read right now, so nothing is left behind
          const whole = (await client.readContract({ address: to, abi: vaultAbi, functionName: "balanceOf", args: [safe] })) as bigint;
          if (whole === 0n) throw new Error("No shares to redeem.");
          data = encodeFunctionData({ abi: vaultAbi, functionName: "redeem", args: [whole, safe, safe] });
        } else {
          data = encodeFunctionData({ abi: vaultAbi, functionName: "withdraw", args: [typed as bigint, safe, safe] });
        }
      }
      await send([{ to, data }]); // no approval needed to take funds back out
      setMsg({ ok: true, text: all ? `Withdrew your whole ${row?.name ?? "position"} position.` : `Withdrew ${formatUnits(typed as bigint, 6)} USDC.` });
      setAmt("");
      setAll(false);
      await Promise.all([bal.refetch(), pos.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <Net chainId={chainId} />

      <KV
        rows={[
          ["In your wallet", `${formatUnits(have, 6)} USDC`],
          [
            "≈ value",
            ethPrice === null
              ? `$${usdcValue.toFixed(2)}`
              : `$${usdcValue.toFixed(2)} · ${formatUnits(ethBal, 18)} ETH ≈ ${ethValue === null ? "—" : `$${ethValue.toFixed(2)}`}`,
          ],
        ]}
      />
      <p className="fine">
        You have <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>

      <h2>Where it earns most</h2>
      <Rows>
        {rows.map((r) => (
          <Row
            key={r.id}
            title={r.name}
            sub={r.sub}
            right={<b>{pct(r.apy)}</b>}
            rightSub={r.apy === null ? "rate unavailable" : "APY today"}
            on={sel === r.id}
            onClick={() => setSel(r.id)}
            data-test="source"
            data-id={r.id}
          />
        ))}
      </Rows>
      {vaultError ? <p className="fine">{vaultError}</p> : null}
      {vaults.isLoading ? <p className="fine">Loading Morpho vaults…</p> : null}

      <h2>{row?.name ?? "Pick a place"}</h2>
      <p className="fine">
        You have <b data-test="position">{formatUnits(position, 6)} USDC</b>
        {sel !== "aave" && sel !== "compound" ? ` (${formatUnits(shares, 6)} shares)` : ""} here · rate {pct(row?.apy ?? null)}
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
        onPill={() => {
          setAmt(formatUnits(position, 6));
          setAll(true);
        }}
        data-test="amount"
      />
      {all && position > 0n ? <p className="fine">Max — taking the whole {formatUnits(position, 6)} USDC (all shares), so nothing is left behind.</p> : null}

      <div className="stack">
        <Go onClick={deposit} busy={busy === "deposit"} disabled={!!depositProblem || !!busy} data-test="deposit">
          Deposit
        </Go>
        <White onClick={withdraw} data-test="withdraw">
          {all && position > 0n ? "Withdraw all" : "Withdraw"}
        </White>
      </div>

      {problem && !busy ? <p className="err">{problem}</p> : null}

      <div data-test="result">
        <Result msg={msg} />
      </div>
      <p className="fine">Exact approval each time · one signature per action · rates read on chain, Morpho list from its API.</p>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseUnits,
  type Address,
} from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Net, Only, Result, Row, Rows, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const CHAIN = 8453;
const APP = "Best USDC yield";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const AAVE_POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB";
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F";
const ZERO: Address = "0x0000000000000000000000000000000000000000";
const MORPHO_API = "https://api.morpho.org/graphql";
const YEAR_SECONDS = 31_536_000;

const poolAbi = [
  {
    type: "function",
    name: "supply",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "onBehalfOf", type: "address" },
      { name: "referralCode", type: "uint16" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "to", type: "address" },
    ],
    outputs: [{ name: "assets", type: "uint256" }],
  },
  {
    type: "function",
    name: "getReserveData",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      {
        name: "data",
        type: "tuple",
        components: [
          { name: "configuration", type: "uint256" },
          { name: "liquidityIndex", type: "uint128" },
          { name: "currentLiquidityRate", type: "uint128" },
          { name: "variableBorrowIndex", type: "uint128" },
          { name: "currentVariableBorrowRate", type: "uint128" },
          { name: "currentStableBorrowRate", type: "uint128" },
          { name: "lastUpdateTimestamp", type: "uint40" },
          { name: "id", type: "uint16" },
          { name: "aTokenAddress", type: "address" },
          { name: "stableDebtTokenAddress", type: "address" },
          { name: "variableDebtTokenAddress", type: "address" },
          { name: "interestRateStrategyAddress", type: "address" },
          { name: "accruedToTreasury", type: "uint128" },
          { name: "unbacked", type: "uint128" },
          { name: "isolationModeTotalDebt", type: "uint128" },
        ],
      },
    ],
  },
] as const;

const cometAbi = [
  {
    type: "function",
    name: "supply",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "getUtilization",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "getSupplyRate",
    stateMutability: "view",
    inputs: [{ name: "utilization", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const vaultAbi = [
  {
    type: "function",
    name: "asset",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "convertToAssets",
    stateMutability: "view",
    inputs: [{ name: "shares", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "deposit",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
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
    outputs: [{ name: "", type: "uint256" }],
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
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

type Kind = "aave" | "compound" | "morpho";
type Market = { id: string; kind: Kind; addr: Address; name: string; rate: number; note?: string };
type Vault = { address: Address; name: string; rate: number; curator: string | null };
type RawVault = {
  address?: unknown;
  name?: string | null;
  state?: { netApy?: number | null; curators?: { name: string }[] | null } | null;
};

const pct = (r: number) => `${r.toFixed(2)}%`;

export default function App() {
  return (
    <Gate title={APP}>
      {({ address, chainId }) =>
        chainId === CHAIN ? <Main safe={address} chainId={chainId} /> : <Only app={APP} nets={[CHAIN]} />
      }
    </Gate>
  );
}

function Main({ safe, chainId }: { safe: Address; chainId: number }) {
  const client = useClient();
  const clientRef = useRef(client);
  clientRef.current = client;

  const [selected, setSelected] = useState<string | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<null | "deposit" | "withdraw">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  // ---- Aave: one read, rate is field [2] in ray -------------------------
  const aaveRead = useReadContract({
    address: AAVE_POOL,
    abi: poolAbi,
    functionName: "getReserveData",
    args: [USDC],
  });
  const aavePct = useMemo(() => {
    const d = aaveRead.data;
    if (d === undefined) return null;
    const fields = d as unknown as readonly bigint[];
    const ray = fields[2];
    return ray === undefined ? null : (Number(ray) / 1e27) * 100;
  }, [aaveRead.data]);

  // ---- Compound: utilization, then the supply rate ----------------------
  const utilRead = useReadContract({ address: COMET, abi: cometAbi, functionName: "getUtilization" });
  const supplyRead = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "getSupplyRate",
    args: [utilRead.data ?? 0n],
    query: { enabled: utilRead.data !== undefined },
  });
  const compPct = useMemo(() => {
    const r = supplyRead.data;
    return r === undefined ? null : (Number(r) / 1e18) * YEAR_SECONDS * 100;
  }, [supplyRead.data]);

  // ---- Morpho: the one outside call, then asset() checked on chain ------
  const [morpho, setMorpho] = useState<{ list: Vault[]; loading: boolean; error: boolean }>({
    list: [],
    loading: true,
    error: false,
  });
  const [round, setRound] = useState(0);

  useEffect(() => {
    let live = true;
    setMorpho(prev => ({ ...prev, loading: true, error: false }));
    const run = async () => {
      try {
        const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
        const res = await fetch(MORPHO_API, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query, variables: { c: [CHAIN], a: [USDC], n: 6 } }),
        });
        if (!res.ok) throw new Error("Morpho API");
        const json = (await res.json()) as { data?: { vaults?: { items?: RawVault[] } } };
        const items = json.data?.vaults?.items ?? [];
        const out: Vault[] = [];
        for (const it of items) {
          const apy = it?.state?.netApy;
          if (typeof apy !== "number") continue;
          const raw = typeof it?.address === "string" ? it.address : "";
          if (raw.length !== 42) continue;
          let asset: Address;
          try {
            asset = await clientRef.current.readContract({
              address: raw as Address,
              abi: vaultAbi,
              functionName: "asset",
            });
          } catch {
            continue;
          }
          if (asset.toLowerCase() !== USDC.toLowerCase()) continue; // never trust the API
          out.push({
            address: asset,
            name: it.name ?? "Morpho vault",
            rate: apy * 100,
            curator: it.state?.curators?.[0]?.name ?? null,
          });
        }
        out.sort((a, b) => b.rate - a.rate);
        if (live) setMorpho({ list: out, loading: false, error: false });
      } catch {
        if (live) setMorpho({ list: [], loading: false, error: true });
      }
    };
    void run();
    return () => {
      live = false;
    };
  }, [round, safe]);

  // ---- one list, best rate first ---------------------------------------
  const sources = useMemo<Market[]>(() => {
    const out: Market[] = [];
    if (aavePct !== null) {
      out.push({ id: "aave", kind: "aave", addr: AAVE_POOL, name: "Aave v3 USDC", rate: aavePct, note: "aUSDC" });
    }
    if (compPct !== null) {
      out.push({
        id: "compound",
        kind: "compound",
        addr: COMET,
        name: "Compound v3 USDC",
        rate: compPct,
        note: "cUSDC",
      });
    }
    for (const v of morpho.list) {
      out.push({
        id: v.address,
        kind: "morpho",
        addr: v.address,
        name: v.name,
        rate: v.rate,
        note: v.curator ?? "Morpho vault",
      });
    }
    return out.sort((a, b) => b.rate - a.rate);
  }, [aavePct, compPct, morpho.list]);

  const pickedId = selected && sources.some(s => s.id === selected) ? selected : sources[0]?.id ?? null;
  const picked = sources.find(s => s.id === pickedId) ?? null;
  const kind: Kind | null = picked ? picked.kind : null;
  const isVault = kind === "morpho";
  const vaultAddr: Address = isVault && picked ? picked.addr : ZERO;

  // ---- balances and the position ---------------------------------------
  const walletRead = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const aavePos = useReadContract({
    address: AUSDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
    query: { enabled: kind === "aave" },
  });
  const compPos = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "balanceOf",
    args: [safe],
    query: { enabled: kind === "compound" },
  });
  const vaultShares = useReadContract({
    address: vaultAddr,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: [safe],
    query: { enabled: isVault },
  });
  const vaultAssets = useReadContract({
    address: vaultAddr,
    abi: vaultAbi,
    functionName: "convertToAssets",
    args: [vaultShares.data ?? 0n],
    query: { enabled: isVault && vaultShares.data !== undefined },
  });

  const have = walletRead.data ?? 0n;
  const haveReady = walletRead.data !== undefined;
  const shares = isVault ? vaultShares.data ?? 0n : 0n;
  const pos =
    kind === "aave"
      ? aavePos.data ?? 0n
      : kind === "compound"
        ? compPos.data ?? 0n
        : isVault
          ? vaultAssets.data ?? 0n
          : 0n;
  const posReady =
    kind === "aave"
      ? aavePos.data !== undefined
      : kind === "compound"
        ? compPos.data !== undefined
        : !isVault || vaultAssets.data !== undefined;

  // ---- what the user typed: string -> bigint, never a float ------------
  const text = amt.trim();
  let amount = 0n;
  let bad = false;
  if (text !== "") {
    try {
      amount = parseUnits(text, 6);
    } catch {
      bad = true;
    }
  }

  const emptySpot = !bad && amount <= 0n && posReady && pos === 0n;

  const depositProblem = bad
    ? "Enter a valid number."
    : !picked
      ? "Pick a place first."
      : text === ""
        ? "Enter an amount."
        : amount <= 0n
          ? "Enter an amount above 0."
          : !haveReady
            ? "Reading your USDC…"
            : amount > have
              ? "Not enough USDC in your wallet."
              : null;

  const withdrawProblem = bad
    ? "Enter a valid number."
    : !picked
      ? "Pick a place first."
      : text === ""
        ? "Enter an amount."
        : amount <= 0n
          ? "Enter an amount above 0."
          : !posReady
            ? "Reading your position…"
            : emptySpot
              ? "Nothing is deposited here yet."
              : amount > pos
                ? "That is more than you have here."
                : null;

  const hint = text !== "" ? (depositProblem ?? withdrawProblem) : null;

  const refresh = async () => {
    await Promise.allSettled([
      walletRead.refetch(),
      aavePos.refetch(),
      compPos.refetch(),
      vaultShares.refetch(),
      vaultAssets.refetch(),
      aaveRead.refetch(),
      utilRead.refetch(),
      supplyRead.refetch(),
    ]);
    setRound(r => r + 1); // re-check the vault list and the rates
  };

  const pick = (id: string) => {
    setSelected(id);
    if (all) {
      setAll(false);
      setAmt("");
    }
    setMsg(null);
  };

  // ---- deposit: approve the exact amount, then deposit, ONE signature ---
  async function deposit() {
    if (busy) return;
    if (depositProblem) {
      setMsg({ ok: false, text: depositProblem });
      return;
    }
    const m = picked;
    if (!m) return;
    setBusy("deposit");
    setMsg(null);
    try {
      const second: Call =
        m.kind === "aave"
          ? {
              to: AAVE_POOL,
              data: encodeFunctionData({
                abi: poolAbi,
                functionName: "supply",
                args: [USDC, amount, safe, 0],
              }),
            }
          : m.kind === "compound"
            ? {
                to: COMET,
                data: encodeFunctionData({ abi: cometAbi, functionName: "supply", args: [USDC, amount] }),
              }
            : {
                to: m.addr,
                data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, safe] }),
              };
      await send([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [m.addr, amount] }) },
        second,
      ]);
      setMsg({ ok: true, text: `Deposited ${text} USDC to ${m.name}.` });
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  // ---- withdraw: "everything" leaves nothing behind ---------------------
  async function withdraw() {
    if (busy) return;
    if (withdrawProblem) {
      setMsg({ ok: false, text: withdrawProblem });
      return;
    }
    const m = picked;
    if (!m) return;
    setBusy("withdraw");
    setMsg(null);
    try {
      let call: Call;
      if (m.kind === "morpho") {
        // read the shares just before sending, then redeem all of them
        const whole = await clientRef.current.readContract({
          address: m.addr,
          abi: vaultAbi,
          functionName: "balanceOf",
          args: [safe],
        });
        call = {
          to: m.addr,
          data: encodeFunctionData({
            abi: vaultAbi,
            functionName: all ? "redeem" : "withdraw",
            args: all ? [whole, safe, safe] : [amount, safe, safe],
          }),
        };
      } else if (m.kind === "compound") {
        call = {
          to: COMET,
          data: encodeFunctionData({
            abi: cometAbi,
            functionName: "withdraw",
            args: [USDC, all ? maxUint256 : amount],
          }),
        };
      } else {
        call = {
          to: AAVE_POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "withdraw",
            args: [USDC, all ? maxUint256 : amount, safe],
          }),
        };
      }
      await send([call]);
      setMsg({ ok: true, text: all ? `Withdrew all of your ${m.name}.` : `Withdrew ${text} USDC.` });
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  const kv = useMemo<[string, string][]>(() => {
    if (!picked) return [];
    const rows: [string, string][] = [
      ["Market", picked.name],
      ["Yearly rate", pct(picked.rate)],
    ];
    if (picked.kind === "morpho") rows.push(["Shares held", formatUnits(shares, 18)]);
    return rows;
  }, [picked, shares]);

  return (
    <div className="stack">
      <Net chainId={chainId} />

      <p className="fine">
        In your wallet <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>

      <h2>Where USDC pays most</h2>
      {morpho.loading && sources.length < 3 && <p className="fine">Reading Morpho vaults…</p>}
      {morpho.error && <p className="err">Morpho vaults did not load. Aave and Compound are still listed.</p>}

      <Rows>
        {sources.map(s => (
          <Row
            key={s.id}
            title={s.name}
            sub={s.note}
            right={pct(s.rate)}
            on={s.id === pickedId}
            onClick={() => pick(s.id)}
            data-test="source"
            data-id={s.id}
          />
        ))}
      </Rows>

      {picked && (
        <>
          <h2>{picked.name}</h2>
          <p className="fine">
            Pays <b data-test="rate">{pct(picked.rate)}</b> a year
          </p>
          <p className="fine">
            You have <b data-test="position">{formatUnits(pos, 6)} USDC</b> here
          </p>
          <KV rows={kv} />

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
              setAmt(formatUnits(pos, 6));
              setAll(true);
            }}
            data-test="amount"
          />

          {hint && <p className="fine">{hint}</p>}
          {busy === "withdraw" && <p className="fine">Waiting for your wallet…</p>}

          <Go
            onClick={deposit}
            busy={busy === "deposit"}
            disabled={!!depositProblem || busy !== null}
            data-test="deposit"
          >
            Deposit
          </Go>
          <White onClick={withdraw} data-test="withdraw">
            Withdraw
          </White>

          <p className="fine">
            Max fills the box with what is deposited here, and withdrawing that takes the whole position. Each
            button asks your wallet once: the approval and the move are signed together, for this amount only.
          </p>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

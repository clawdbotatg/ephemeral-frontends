import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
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
  address: string;
  name: string | null;
  state?: { netApy?: number | null; curators?: { name: string }[] | null } | null;
};

const pct = (r: number) => `${r.toFixed(2)}%`;

export default function App() {
  return (
    <Gate title={APP}>
      {({ address, chainId }) =>
        chainId === CHAIN ? (
          <Main safe={address} chainId={chainId} />
        ) : (
          <Only app={APP} nets={[CHAIN]} />
        )
      }
    </Gate>
  );
}

function Main({ safe, chainId }: { safe: Address; chainId: number }) {
  const client = useClient();

  const [selected, setSelected] = useState<string | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<null | "deposit" | "withdraw">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  // ---- rates, read through the wallet -----------------------------------
  const aaveQ = useQuery({
    queryKey: ["aave-rate", safe],
    queryFn: async () => {
      const d = await client.readContract({
        address: AAVE_POOL,
        abi: poolAbi,
        functionName: "getReserveData",
        args: [USDC],
      });
      const fields = d as unknown as readonly bigint[];
      return (Number(fields[2]) / 1e27) * 100; // ray -> percent a year
    },
  });

  const compQ = useQuery({
    queryKey: ["comet-rate"],
    queryFn: async () => {
      const u = await client.readContract({
        address: COMET,
        abi: cometAbi,
        functionName: "getUtilization",
      });
      const r = await client.readContract({
        address: COMET,
        abi: cometAbi,
        functionName: "getSupplyRate",
        args: [u],
      });
      return (Number(r) / 1e18) * 31_536_000 * 100; // per second -> percent a year
    },
  });

  const vaultsQ = useQuery({
    queryKey: ["morpho-vaults", safe],
    queryFn: async (): Promise<Vault[]> => {
      const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
      const res = await fetch("https://api.morpho.org/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, variables: { c: [CHAIN], a: [USDC], n: 6 } }),
      });
      if (!res.ok) throw new Error(`Morpho API ${res.status}`);
      const json = (await res.json()) as { data?: { vaults?: { items?: RawVault[] } } };
      const items = json.data?.vaults?.items ?? [];
      const out: Vault[] = [];
      for (const it of items) {
        const apy = it.state?.netApy;
        if (typeof apy !== "number") continue;
        let asset: Address;
        try {
          asset = await client.readContract({
            address: it.address as Address,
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
      return out;
    },
    staleTime: 60_000,
  });

  const vaultData = vaultsQ.data;

  // one list, best rate first
  const sources = useMemo(() => {
    const out: Market[] = [];
    if (aaveQ.data !== undefined) {
      out.push({ id: "aave", kind: "aave", addr: AAVE_POOL, name: "Aave v3 USDC", rate: aaveQ.data, note: "aUSDC" });
    }
    if (compQ.data !== undefined) {
      out.push({
        id: "compound",
        kind: "compound",
        addr: COMET,
        name: "Compound v3 USDC",
        rate: compQ.data,
        note: "cUSDC",
      });
    }
    for (const v of vaultData ?? []) {
      out.push({
        id: v.address,
        kind: "morpho",
        addr: v.address,
        name: v.name,
        rate: v.rate,
        note: v.curator ?? undefined,
      });
    }
    out.sort((a, b) => b.rate - a.rate);
    return out;
  }, [aaveQ.data, compQ.data, vaultData]);

  const pickedId = selected && sources.some((s) => s.id === selected) ? selected : sources[0]?.id ?? null;
  const picked = sources.find((s) => s.id === pickedId) ?? null;
  const kind = picked ? picked.kind : null;
  const vaultAddr: Address | undefined = picked && picked.kind === "morpho" ? picked.addr : undefined;

  // ---- balances and the position ---------------------------------------
  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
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
  const morphoPos = useQuery({
    queryKey: ["morpho-position", vaultAddr, safe],
    enabled: !!vaultAddr,
    queryFn: async () => {
      const a = vaultAddr as Address;
      const shares = await client.readContract({
        address: a,
        abi: vaultAbi,
        functionName: "balanceOf",
        args: [safe],
      });
      const assets = await client.readContract({
        address: a,
        abi: vaultAbi,
        functionName: "convertToAssets",
        args: [shares],
      });
      return { shares, assets };
    },
  });

  const have = usdc.data ?? 0n;
  const haveReady = usdc.data !== undefined;
  const shares = kind === "morpho" ? morphoPos.data?.shares ?? 0n : 0n;
  const pos =
    kind === "aave" ? aavePos.data ?? 0n : kind === "compound" ? compPos.data ?? 0n : morphoPos.data?.assets ?? 0n;
  const posReady =
    kind === "aave"
      ? !aavePos.isPending
      : kind === "compound"
        ? !compPos.isPending
        : !vaultAddr || !morphoPos.isPending;

  // ---- what the user typed (string -> bigint, never a float) ------------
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

  const depositProblem = bad
    ? "Enter a valid number."
    : !picked
      ? "Pick a place first."
      : text === "" || amount <= 0n
        ? "Enter an amount."
        : !haveReady
          ? "Reading your USDC…"
          : amount > have
            ? "Not enough USDC."
            : null;

  const withdrawProblem = bad
    ? "Enter a valid number."
    : !picked
      ? "Pick a place first."
      : text === "" || amount <= 0n
        ? "Enter an amount."
        : !posReady
          ? "Reading your position…"
          : amount > pos
            ? "That is more than you have here."
            : null;

  const refresh = async () => {
    await Promise.allSettled([
      usdc.refetch(),
      aavePos.refetch(),
      compPos.refetch(),
      morphoPos.refetch(),
      aaveQ.refetch(),
      compQ.refetch(),
      vaultsQ.refetch(),
    ]);
  };

  const pick = (id: string) => {
    setSelected(id);
    if (all) {
      setAll(false);
      setAmt("");
    }
    setMsg(null);
  };

  // ---- deposit: approve the exact amount + deposit, ONE signature -------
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
        // read the shares just before sending, then redeem them all
        const s = await client.readContract({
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
            args: all ? [s, safe, safe] : [amount, safe, safe],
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

  const kv: [string, string][] = [];
  if (picked) {
    kv.push(["Market", picked.name]);
    kv.push(["Yearly rate", pct(picked.rate)]);
    if (picked.kind === "morpho") kv.push(["Shares held", formatUnits(shares, 18)]);
  }

  return (
    <div className="stack">
      <Net chainId={chainId} />

      <p className="fine">
        In your wallet <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>

      <h2>Best rate on USDC</h2>
      {vaultsQ.isPending && <p className="fine">Loading Morpho vaults…</p>}
      {vaultsQ.isError && <p className="err">Morpho vaults did not load. Aave and Compound are still listed.</p>}

      <Rows>
        {sources.map((s) => (
          <Row
            key={s.id}
            title={s.name}
            sub={s.note}
            right={pct(s.rate)}
            rightSub="yearly"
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
            Today’s rate <b data-test="rate">{pct(picked.rate)}</b> a year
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

          {text !== "" && (depositProblem ?? withdrawProblem) && (
            <p className="fine">{depositProblem ?? withdrawProblem}</p>
          )}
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
            Max fills the box with what is deposited here; withdrawing that takes the whole position. Each button
            asks your wallet once — the approval and the move are signed together, for this amount only.
          </p>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

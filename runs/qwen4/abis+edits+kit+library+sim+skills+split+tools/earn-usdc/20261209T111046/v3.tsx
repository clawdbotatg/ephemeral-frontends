import { useEffect, useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, maxUint256, parseUnits, type Address } from "viem";
import { useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, Only, Result, Row, Rows } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address; // Base, 6 decimals
const AAVE_POOL = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5" as Address;
const AUSDC = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB" as Address;
const COMET = "0xb125E6687d4313864e53df431d5425969c15Eb2F" as Address;

const poolAbi = [
  {
    type: "function",
    name: "getReserveData",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        internalType: "struct",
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
          { name: "debtTokenIndex", type: "uint128" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "supply",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "onBehalfOf", type: "address" },
      { name: "referral", type: "uint16" },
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
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const cometAbi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  { type: "function", name: "getUtilization", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint256" }] },
  {
    type: "function",
    name: "getSupplyRate",
    stateMutability: "view",
    inputs: [{ name: "", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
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
] as const;

const vaultAbi = [
  { type: "function", name: "asset", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "", type: "address" }],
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

const SECONDS_YEAR = 31_536_000n;

export default function App() {
  return (
    <Gate title="USDC yield">
      {({ address, chainId }) => (chainId === 8453 ? <Main safe={address} /> : <Only app="USDC yield" nets={[8453]} />)}
    </Gate>
  );
}

type Kind = "aave" | "compound" | "morpho";
type Place = { kind: Kind; id: Address; name: string; apy: number | null };

function Main({ safe }: { safe: Address }) {
  const client = useClient();

  const bal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const aaveRate = useReadContract({ address: AAVE_POOL, abi: poolAbi, functionName: "getReserveData", args: [USDC] });
  const aavePos = useReadContract({ address: AUSDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const compPos = useReadContract({ address: COMET, abi: cometAbi, functionName: "balanceOf", args: [safe] });

  const compRate = useQuery({
    queryKey: ["compound", "supplyRate"],
    queryFn: async () => {
      const u = await client.readContract({ address: COMET, abi: cometAbi, functionName: "getUtilization", args: [] });
      const r = await client.readContract({ address: COMET, abi: cometAbi, functionName: "getSupplyRate", args: [u] });
      return (Number(r) / 1e18) * Number(SECONDS_YEAR) * 100;
    },
  });

  const vaults = useQuery({
    queryKey: ["morpho", "usdcVaults"],
    queryFn: async () => {
      const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
      const res = await fetch("https://api.morpho.org/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }),
      });
      if (!res.ok) throw new Error("Morpho API");
      const body = (await res.json()) as {
        data?: { vaults?: { items?: { address: string; name: string; state?: { netApy?: number | null } | null }[] } };
      };
      const items = body.data?.vaults?.items ?? [];
      const kept: Place[] = [];
      for (const it of items) {
        try {
          const asset = await client.readContract({ address: it.address as Address, abi: vaultAbi, functionName: "asset", args: [] });
          if (asset.toLowerCase() !== USDC.toLowerCase()) continue;
          kept.push({ kind: "morpho", id: it.address as Address, name: it.name || "Vault", apy: it.state?.netApy ?? null });
        } catch {
          // not a USDC vault we can read: skip
        }
      }
      return kept;
    },
  });

  const unsorted: Place[] = [
    {
      kind: "aave",
      id: AAVE_POOL,
      name: "Aave",
      apy: aaveRate.data === undefined ? null : Number(aaveRate.data.currentLiquidityRate) / 1e25,
    },
    { kind: "compound", id: COMET, name: "Compound", apy: compRate.data ?? null },
    ...(vaults.data ?? []),
  ];
  const places = [...unsorted].sort((a, b) => (b.apy ?? -1) - (a.apy ?? -1));

  const [selId, setSelId] = useState<string | null>(null);
  useEffect(() => {
    if (selId === null && places.length > 0) setSelId(places[0].kind === "morpho" ? places[0].id : places[0].kind);
  }, [places, selId]);

  const sel = places.find((p) => (p.kind === "morpho" ? p.id === selId : p.kind === selId)) ?? null;
  const isMorpho = sel?.kind === "morpho";

  const shares = useReadContract({
    address: (isMorpho ? sel!.id : USDC) as Address,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: [safe],
    query: { enabled: isMorpho },
  });
  const vaultPos = useReadContract({
    address: (isMorpho ? sel!.id : USDC) as Address,
    abi: vaultAbi,
    functionName: "convertToAssets",
    args: [shares.data ?? 0n],
    query: { enabled: isMorpho && shares.data !== undefined },
  });

  const pos = isMorpho
    ? (vaultPos.data ?? 0n)
    : sel?.kind === "aave"
      ? (aavePos.data ?? 0n)
      : sel?.kind === "compound"
        ? (compPos.data ?? 0n)
        : 0n;

  const have = bal.data ?? 0n;

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let amount = 0n;
  let amtErr: string | null = null;
  if (amt.trim() !== "") {
    try {
      amount = parseUnits(amt.trim(), 6);
    } catch {
      amtErr = "Enter an amount in USDC (up to 6 decimals).";
    }
  }

  const depositProblem =
    !sel ? "Pick a place." : amt.trim() === "" ? "Enter an amount." : amtErr ?? (amount <= 0n ? "Enter an amount." : amount > have ? "Not enough USDC in the wallet." : null);

  const withdrawProblem =
    !sel
      ? "Pick a place."
      : !all && amt.trim() === ""
        ? "Enter an amount."
        : !all && amtErr
          ? amtErr
          : pos <= 0n
            ? "Nothing deposited there yet."
            : !all && amount <= 0n
              ? "Enter an amount."
              : !all && amount > pos
                ? "That is more than you have there."
                : null;

  const approve = (spender: Address, value: bigint): Call => ({
    to: USDC,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, value] }),
  });

  async function refresh() {
    await Promise.allSettled([
      bal.refetch(),
      aaveRate.refetch(),
      aavePos.refetch(),
      compPos.refetch(),
      compRate.refetch(),
      vaults.refetch(),
      shares.refetch(),
      vaultPos.refetch(),
    ]);
  }

  async function deposit() {
    if (!sel || depositProblem) return;
    setBusy("deposit");
    setMsg(null);
    try {
      const calls: Call[] =
        sel.kind === "aave"
          ? [
              approve(AAVE_POOL, amount),
              { to: AAVE_POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [USDC, amount, safe, 0] }) },
            ]
          : sel.kind === "compound"
            ? [
                approve(COMET, amount),
                { to: COMET, data: encodeFunctionData({ abi: cometAbi, functionName: "supply", args: [USDC, amount] }) },
              ]
            : [
                approve(sel.id, amount),
                { to: sel.id, data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, safe] }) },
              ];
      await send(calls);
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, 6)} USDC to ${sel.name}.` });
      setAmt("");
      setAll(false);
      await refresh();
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
      let calls: Call[];
      if (sel.kind === "morpho" && all) {
        const whole = await client.readContract({ address: sel.id, abi: vaultAbi, functionName: "balanceOf", args: [safe] });
        calls = [{ to: sel.id, data: encodeFunctionData({ abi: vaultAbi, functionName: "redeem", args: [whole, safe, safe] }) }];
      } else if (sel.kind === "aave") {
        calls = [
          { to: AAVE_POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [USDC, all ? maxUint256 : amount, safe] }) },
        ];
      } else if (sel.kind === "compound") {
        calls = [
          { to: COMET, data: encodeFunctionData({ abi: cometAbi, functionName: "withdraw", args: [USDC, all ? maxUint256 : amount] }) },
        ];
      } else {
        calls = [
          { to: sel.id, data: encodeFunctionData({ abi: vaultAbi, functionName: "withdraw", args: [amount, safe, safe] }) },
        ];
      }
      await send(calls);
      setMsg({ ok: true, text: all ? `Withdrew all of your ${sel.name} USDC.` : `Withdrew ${formatUnits(amount, 6)} USDC from ${sel.name}.` });
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        You have <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>

      {places.length === 0 && <p className="fine">Loading places to earn on…</p>}

      <Rows>
        {places.map((p) => {
          const id = p.kind === "morpho" ? p.id : p.kind;
          return (
            <Row
              key={id}
              title={p.name}
              sub={p.apy === null ? "rate unavailable" : "today's rate"}
              right={p.apy === null ? "—" : `${p.apy.toFixed(2)}%`}
              on={selId === id}
              onClick={() => {
                setSelId(id);
                setAmt("");
                setAll(false);
                setMsg(null);
              }}
              data-test="source"
              data-id={id}
            />
          );
        })}
      </Rows>

      {sel && (
        <>
          <p className="fine">
            In {sel.name}: <b data-test="position">{formatUnits(pos, 6)} USDC</b>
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
            pillOff={pos <= 0n}
            onPill={() => {
              setAmt(formatUnits(pos, 6));
              setAll(true);
            }}
            data-test="amount"
          />
          {all && <p className="fine">Max: everything in {sel.name}, leaving nothing behind.</p>}
          {(amt || pos > 0n) && withdrawProblem && <p className="err">{withdrawProblem}</p>}
          <Go onClick={deposit} busy={busy === "deposit"} disabled={!!depositProblem} data-test="deposit">
            Deposit
          </Go>
          <Go onClick={withdraw} busy={busy === "withdraw"} disabled={!!withdrawProblem} data-test="withdraw">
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

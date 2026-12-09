import { useMemo, useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseUnits,
  type Address,
} from "viem";
import { useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, Only, Progress, Result, Row, Rows, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const AAVE_POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const A_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB";
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F";

const YEAR_SECONDS = 31_536_000n;

const aavePoolAbi = [
  {
    type: "function",
    name: "getReserveData",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      {
        name: "",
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
          { name: "interestStrategyAddress", type: "address" },
          { name: "unusedATokens", type: "uint128" },
          { name: "totalATokens", type: "uint128" },
          { name: "reserveTick", type: "int256" },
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
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "", type: "address" }],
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

const GQL = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name netApy}}}`;

type Venue = { id: string; name: string; kind: "aave" | "compound" | "morpho"; apy: number | null };

function apyText(apy: number | null) {
  return apy === null || !Number.isFinite(apy) ? "—" : `${(apy * 100).toFixed(2)}%`;
}

export default function App() {
  return (
    <Gate title="Best USDC rate">
      {({ address, chainId }) =>
        chainId === 8453 ? (
          <Main safe={address} />
        ) : (
          <Only app="Best USDC rate" nets={[8453]} />
        )
      }
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();
  const t0 = useMemo(() => Date.now(), []);
  const [picked, setPicked] = useState<string | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const bal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  async function big(r: unknown): Promise<bigint> {
    return typeof r === "bigint" ? r : 0n;
  }

  async function aaveRate(): Promise<Venue[]> {
    try {
      const rd = await client.readContract({
        address: AAVE_POOL,
        abi: aavePoolAbi,
        functionName: "getReserveData",
        args: [USDC],
      });
      const rate = typeof rd[2] === "bigint" ? (rd[2] as bigint) : 0n;
      return [{ id: "aave", name: "Aave v3", kind: "aave", apy: Number(rate) / 1e27 }];
    } catch {
      return [];
    }
  }

  async function compoundRate(): Promise<Venue[]> {
    try {
      const util = await big(
        await client.readContract({
          address: COMET,
          abi: cometAbi,
          functionName: "getUtilization",
        })
      );
      const perSec = await big(
        await client.readContract({
          address: COMET,
          abi: cometAbi,
          functionName: "getSupplyRate",
          args: [util],
        })
      );
      const apy = Number((perSec * YEAR_SECONDS) / 10n ** 18n) / 1e18;
      return [{ id: "compound", name: "Compound v3 (USDC)", kind: "compound", apy }];
    } catch {
      return [];
    }
  }

  async function morphoVenues(): Promise<Venue[]> {
    try {
      const res = await fetch("https://api.morpho.org/graphql", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: GQL, variables: { c: [8453], a: [USDC], n: 6 } }),
      });
      const j = (await res.json()) as {
        data?: { vaults?: { items?: { address: string; name: string; netApy: number | null }[] } };
      };
      const items = j?.data?.vaults?.items ?? [];
      const checked = await Promise.all(
        items.map(async (it): Promise<Venue | null> => {
          try {
            const asset = await big(
              await client.readContract({
                address: it.address as Address,
                abi: vaultAbi,
                functionName: "asset",
              })
            );
            const addr = await client.readContract({
              address: it.address as Address,
              abi: vaultAbi,
              functionName: "asset",
            });
            if (typeof addr !== "string" || addr.toLowerCase() !== USDC.toLowerCase()) return null;
            void asset;
            return {
              id: it.address,
              name: it.name || `Morpho vault`,
              kind: "morpho",
              apy: it.netApy === null || it.netApy === undefined ? null : Number(it.netApy),
            };
          } catch {
            return null;
          }
        })
      );
      return checked.filter((v): v is Venue => v !== null);
    } catch {
      return [];
    }
  }

  const q = useQuery({
    queryKey: ["venues", safe],
    queryFn: async (): Promise<Venue[]> => {
      const [a, c, m] = await Promise.all([aaveRate(), compoundRate(), morphoVenues()]);
      return [...a, ...c, ...m].sort((x, y) => (y.apy ?? -1) - (x.apy ?? -1));
    },
    refetchInterval: 60_000,
  });

  const venues = q.data ?? [];
  const active = venues.find((v) => v.id === picked) ?? venues[0] ?? null;
  const vault = active?.kind === "morpho" ? (active.id as Address) : undefined;

  const posQ = useQuery({
    queryKey: ["pos", safe, active?.id ?? "-"],
    enabled: !!active,
    queryFn: async (): Promise<{ assets: bigint; shares: bigint | null }> => {
      if (!active) return { assets: 0n, shares: null };
      if (active.kind === "aave") {
        return {
          assets: await big(
            await client.readContract({
              address: A_USDC,
              abi: erc20Abi,
              functionName: "balanceOf",
              args: [safe],
            })
          ),
          shares: null,
        };
      }
      if (active.kind === "compound") {
        return {
          assets: await big(
            await client.readContract({
              address: COMET,
              abi: erc20Abi,
              functionName: "balanceOf",
              args: [safe],
            })
          ),
          shares: null,
        };
      }
      const shares = await big(
        await client.readContract({
          address: vault as Address,
          abi: vaultAbi,
          functionName: "balanceOf",
          args: [safe],
        })
      );
      const assets = await big(
        await client.readContract({
          address: vault as Address,
          abi: vaultAbi,
          functionName: "convertToAssets",
          args: [shares],
        })
      );
      return { assets, shares };
    },
  });

  const have = bal.data ?? 0n;
  const pos = posQ.data?.assets ?? 0n;

  let amount = 0n;
  let parsed = true;
  try {
    amount = amt.trim() === "" ? 0n : parseUnits(amt.trim(), 6);
  } catch {
    parsed = false;
  }

  const wantWithdraw = busy === "withdraw";
  let problem: string | null = null;
  if (!active) problem = "No venue loaded.";
  else if (amt.trim() === "") problem = "Enter an amount.";
  else if (!parsed) problem = "Enter a valid amount.";
  else if (amount <= 0n) problem = "Enter an amount.";
  else if (busy) problem = null;
  else if (wantWithdraw && amount > pos) problem = "More than your deposit there.";
  else if (!wantWithdraw && amount > have) problem = "Not enough USDC in the wallet.";

  function refresh() {
    void bal.refetch();
    void posQ.refetch();
    void q.refetch();
  }

  function approve(spender: Address, value: bigint): Call {
    return {
      to: USDC,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [spender, value],
      }),
    };
  }

  async function deposit() {
    if (!active || problem) return;
    setBusy("deposit");
    setMsg(null);
    try {
      const calls: Call[] = [];
      if (active.kind === "aave") {
        calls.push(approve(AAVE_POOL, amount));
        calls.push({
          to: AAVE_POOL,
          data: encodeFunctionData({
            abi: aavePoolAbi,
            functionName: "supply",
            args: [USDC, amount, safe, 0],
          }),
        });
      } else if (active.kind === "compound") {
        calls.push(approve(COMET, amount));
        calls.push({
          to: COMET,
          data: encodeFunctionData({
            abi: cometAbi,
            functionName: "supply",
            args: [USDC, amount],
          }),
        });
      } else {
        calls.push(approve(vault as Address, amount));
        calls.push({
          to: vault as Address,
          data: encodeFunctionData({
            abi: vaultAbi,
            functionName: "deposit",
            args: [amount, safe],
          }),
        });
      }
      await send(calls);
      setMsg({ ok: true, text: `Deposited ${amt.trim()} USDC into ${active.name}.` });
      setAmt("");
      setAll(false);
      refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function withdraw() {
    if (!active || problem) return;
    setBusy("withdraw");
    setMsg(null);
    try {
      const calls: Call[] = [];
      if (active.kind === "aave") {
        calls.push({
          to: AAVE_POOL,
          data: encodeFunctionData({
            abi: aavePoolAbi,
            functionName: "withdraw",
            args: [USDC, all ? maxUint256 : amount, safe],
          }),
        });
      } else if (active.kind === "compound") {
        calls.push({
          to: COMET,
          data: encodeFunctionData({
            abi: cometAbi,
            functionName: "withdraw",
            args: [USDC, all ? maxUint256 : amount],
          }),
        });
      } else {
        // Redeem the whole share balance so nothing is left behind.
        const shares = await big(
          await client.readContract({
            address: vault as Address,
            abi: vaultAbi,
            functionName: "balanceOf",
            args: [safe],
          })
        );
        if (shares <= 0n) throw new Error("nothing deposited");
        calls.push({
          to: vault as Address,
          data: encodeFunctionData({
            abi: vaultAbi,
            functionName: "redeem",
            args: [shares, safe, safe],
          }),
        });
      }
      await send(calls);
      setMsg({ ok: true, text: `Withdrew from ${active.name}.` });
      setAmt("");
      setAll(false);
      refresh();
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

      {q.isPending && <Progress startedAt={t0} ms={4000} label="Reading rates" />}
      {q.isError && <p className="err">Could not read rates. Rates may be missing.</p>}
      {!q.isPending && venues.length === 0 && <p className="err">No USDC venues found.</p>}

      <h2>Best rate</h2>
      <Rows>
        {venues.map((v) => (
          <Row
            key={v.id}
            title={v.name}
            sub={v.kind === "morpho" ? "Morpho vault" : v.kind === "aave" ? "Aave v3 Pool" : "Compound v3"}
            right={apyText(v.apy)}
            rightSub="APY"
            on={active?.id === v.id}
            onClick={() => {
              setPicked(v.id);
              setAmt("");
              setAll(false);
              setMsg(null);
            }}
            data-test="source"
            data-id={v.id}
          />
        ))}
      </Rows>

      {active && (
        <>
          <h2>{active.name}</h2>
          <p className="fine">
            Deposited: <b data-test="position">{posQ.isPending ? "…" : `${formatUnits(pos, 6)} USDC`}</b>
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
          {amt !== "" && problem && <p className="fine">{problem}</p>}
          <div style={{ display: "flex", gap: 8 }}>
            <Go onClick={deposit} busy={busy === "deposit"} disabled={!!problem || busy !== null} data-test="deposit">
              Deposit
            </Go>
            <White
              onClick={withdraw}
              data-test="withdraw"
            >
              {busy === "withdraw" ? "Sign in your wallet…" : "Withdraw"}
            </White>
          </div>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>

      <p className="fine">
        Approvals are for the exact amount, in the same batch as the deposit. Rates are read live; Morpho rates come
        from the Morpho API.
      </p>
    </div>
  );
}

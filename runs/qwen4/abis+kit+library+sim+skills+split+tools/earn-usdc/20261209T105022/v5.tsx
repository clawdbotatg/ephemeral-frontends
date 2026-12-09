import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  isAddress,
  maxUint256,
  parseUnits,
  type Address,
} from "viem";
import { useQuery } from "@tanstack/react-query";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Only, Result, Rows, Row } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

/* USDC on Base, 6 decimals */
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

/* Aave v3 */
const AAVE_POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const A_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB";

/* Compound v3 (Comet USDC) */
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F";

/* Chainlink ETH/USD on Base, for the dollar hint only */
const ETH_FEED: Address = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70";

const SECONDS_YEAR = 31_536_000;
const RAY = 10n ** 27n;
const RAY_1E18 = 10n ** 18n;

/* ------------------------------- ABIs ------------------------------- */

const aavePoolAbi = [
  {
    type: "function",
    name: "getReserveData",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      {
        name: "res",
        type: "tuple",
        components: [
          { name: "configuration", type: "tuple", components: [{ name: "data", type: "uint256" }] },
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
    outputs: [{ name: "", type: "uint64" }],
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
      { name: "owner", type: "address" },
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

const feedAbi = [
  {
    type: "function",
    name: "latestRoundData",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
  },
] as const;

/* ------------------------------ helpers ------------------------------ */

type Kind = "aave" | "compound" | "morpho";
type Source = { id: string; kind: Kind; name: string; apy: number | null };

/** whole-coin string -> base units. No floating point anywhere near the chain. */
function parseWhole(text: string, dec: number): bigint | null {
  const s = text.trim();
  if (!/^\d*\.?\d*$/.test(s) || s === "" || s === ".") return null;
  const [wholeRaw, fracRaw = ""] = s.split(".");
  const whole = wholeRaw === "" ? "0" : wholeRaw;
  const frac = (fracRaw + "0".repeat(dec)).slice(0, dec);
  try {
    return parseUnits(`${whole}.${frac}`, dec);
  } catch {
    return null;
  }
}

function apyText(apy: number | null): string {
  if (apy === null || !Number.isFinite(apy)) return "—";
  return `${apy.toFixed(2)}%`;
}

function shortAddr(a: string): string {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

/** Fetch the biggest listed Morpho USDC vaults on Base and verify each one on chain. */
async function loadMorphoVaults(client: ReturnType<typeof useClient>): Promise<Source[]> {
  const res = await fetch("https://api.morpho.org/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      query:
        "query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{netApy}}}}",
      variables: { c: [8453], a: [USDC.toLowerCase()], n: 6 },
    }),
  });
  if (!res.ok) throw new Error("vault list failed");
  const json = (await res.json()) as {
    data?: {
      vaults?: {
        items?: { address: string; name?: string; state?: { netApy?: number | null } }[] | null;
      } | null;
    };
  };
  const items = json.data?.vaults?.items ?? [];
  const out: Source[] = [];
  for (const item of items) {
    if (!isAddress(item.address)) continue;
    try {
      const asset = (await client.readContract({
        address: item.address as Address,
        abi: vaultAbi,
        functionName: "asset",
      })) as Address;
      if (asset.toLowerCase() !== USDC.toLowerCase()) continue;
      const one: Source = {
        id: item.address.toLowerCase(),
        kind: "morpho",
        name: item.name || `Morpho ${shortAddr(item.address)}`,
        apy: typeof item.state?.netApy === "number" ? item.state.netApy * 100 : null,
      };
      out.push(one);
    } catch {
      /* skip vaults that fail the asset() check */
    }
  }
  return out;
}

/* -------------------------------- app -------------------------------- */

export default function App() {
  return (
    <Gate title="USDC yield">
      {({ address, chainId }) =>
        chainId === 8453 ? <Yield safe={address} /> : <Only app="USDC yield" nets={[8453]} />
      }
    </Gate>
  );
}

function Yield({ safe }: { safe: Address }) {
  const client = useClient();
  const [sel, setSel] = useState<Kind>("aave");
  const [selAddr, setSelAddr] = useState<string | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<"" | "deposit" | "withdraw">("");
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  /* wallet USDC */
  const wallet = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  /* Aave: aUSDC position + ray supply rate */
  const aavePos = useReadContract({
    address: A_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const aaveRate = useQuery({
    queryKey: ["aaveRate"],
    queryFn: async (): Promise<number> => {
      const res = await client.readContract({
        address: AAVE_POOL,
        abi: aavePoolAbi,
        functionName: "getReserveData",
        args: [USDC],
      });
      /* one struct output: an object with named fields (defensive array access too) */
      const ray =
        Array.isArray(res)
          ? BigInt((res[2] as { currentLiquidityRate?: bigint } | bigint))
          : BigInt(res.currentLiquidityRate ?? 0n);
      return (Number(ray) / Number(RAY)) * 100;
    },
    staleTime: 30_000,
  });

  /* Compound: position + per-second supply rate */
  const cmpPos = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "balanceOf",
    args: [safe],
  });
  const cmpRate = useQuery({
    queryKey: ["cmpRate"],
    queryFn: async (): Promise<number> => {
      const util = await client.readContract({
        address: COMET,
        abi: cometAbi,
        functionName: "getUtilization",
      });
      const perSec = await client.readContract({
        address: COMET,
        abi: cometAbi,
        functionName: "getSupplyRate",
        args: [util],
      });
      return (Number(perSec) / Number(RAY_1E18)) * SECONDS_YEAR * 100;
    },
    staleTime: 30_000,
  });

  /* Morpho: vault list from the API, each verified on chain against USDC */
  const vaults = useQuery<Source[], Error>({
    queryKey: ["morphoVaults"],
    queryFn: (): Promise<Source[]> => loadMorphoVaults(client),
    staleTime: 5 * 60_000,
    retry: 1,
  });

  const morphoList: Source[] = vaults.data ?? [];
  const list: Source[] = [
    { id: "aave", kind: "aave" as Kind, name: "Aave v3 · USDC", apy: aaveRate.data ?? null },
    { id: "compound", kind: "compound" as Kind, name: "Compound v3 · USDC", apy: cmpRate.data ?? null },
    ...morphoList,
  ].sort((a, b) => (b.apy ?? -1) - (a.apy ?? -1));

  const picked: Source | undefined =
    sel === "morpho" ? list.find((s) => s.id === selAddr) : list.find((s) => s.kind === sel);
  const pickedId = picked?.id ?? null;
  const pickedKind: Kind = picked?.kind ?? "aave";

  /* picked position: shares and assets for Morpho, plain balance otherwise */
  const position = useQuery({
    queryKey: ["position", pickedId],
    enabled: !!pickedId,
    queryFn: async () => {
      if (pickedKind === "aave") {
        const bal = (await client.readContract({
          address: A_USDC,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [safe],
        })) as bigint;
        return { shares: bal, assets: bal };
      }
      if (pickedKind === "compound") {
        const bal = (await client.readContract({
          address: COMET,
          abi: cometAbi,
          functionName: "balanceOf",
          args: [safe],
        })) as bigint;
        return { shares: bal, assets: bal };
      }
      const shares = (await client.readContract({
        address: pickedId as Address,
        abi: vaultAbi,
        functionName: "balanceOf",
        args: [safe],
      })) as bigint;
      const assets =
        shares === 0n
          ? 0n
          : ((await client.readContract({
              address: pickedId as Address,
              abi: vaultAbi,
              functionName: "convertToAssets",
              args: [shares],
            })) as bigint);
      return { shares, assets };
    },
  });

  const posAssets = position.data?.assets ?? 0n;
  const walletUsdc = wallet.data ?? 0n;

  const typed = parseWhole(amt, 6);
  const badInput = amt.trim() !== "" && typed === null;
  const wantAll = all || (typed !== null && typed >= posAssets);

  const depositProblem =
    typed === null
      ? amt.trim() === ""
        ? "Enter an amount."
        : "Not a valid amount."
      : typed === 0n
        ? "Enter an amount."
        : typed > walletUsdc
          ? "Not enough USDC in the wallet."
          : null;
  const withdrawProblem =
    typed === null
      ? amt.trim() === ""
        ? "Enter an amount."
        : "Not a valid amount."
      : wantAll
        ? posAssets === 0n
          ? "Nothing deposited here yet."
          : null
        : typed === 0n
          ? "Enter an amount."
          : typed > posAssets
            ? "More than you have deposited here."
            : null;

  /* ETH for gas, and the dollar hint (Chainlink ETH/USD) */
  const eth = useQuery({
    queryKey: ["eth"],
    queryFn: async () => {
      const bal = (await client.getBalance({ address: safe })) as bigint;
      let price = 0;
      try {
        const round = await client.readContract({
          address: ETH_FEED,
          abi: feedAbi,
          functionName: "latestRoundData",
        });
        price = Number(round[1]) / 1e8;
      } catch {
        price = 0;
      }
      return { bal, price };
    },
    staleTime: 60_000,
  });
  const ethBal = eth.data?.bal ?? 0n;
  const ethPrice = eth.data?.price ?? 0;

  function refetchAll() {
    void wallet.refetch();
    void aavePos.refetch();
    void cmpPos.refetch();
    void aaveRate.refetch();
    void cmpRate.refetch();
    void vaults.refetch();
    void position.refetch();
    void eth.refetch();
  }

  async function run(mode: "deposit" | "withdraw") {
    const where = picked;
    if (!where) return;
    const amount = typed;
    if (amount === null) return;
    if (mode === "deposit" && (depositProblem || amount === 0n)) return;
    if (mode === "withdraw" && (withdrawProblem || posAssets === 0n)) return;

    setBusy(mode);
    setMsg(null);
    try {
      const calls: Call[] = [];
      const approve = (to: Address, value: bigint) => ({
        to: USDC,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: "approve",
          args: [to, value],
        }),
      });

      if (mode === "deposit") {
        if (where.kind === "aave") {
          calls.push(
            approve(AAVE_POOL, amount),
            {
              to: AAVE_POOL,
              data: encodeFunctionData({
                abi: aavePoolAbi,
                functionName: "supply",
                args: [USDC, amount, safe, 0],
              }),
            },
          );
        } else if (where.kind === "compound") {
          calls.push(
            approve(COMET, amount),
            {
              to: COMET,
              data: encodeFunctionData({
                abi: cometAbi,
                functionName: "supply",
                args: [USDC, amount],
              }),
            },
          );
        } else {
          calls.push(
            approve(where.id as Address, amount),
            {
              to: where.id as Address,
              data: encodeFunctionData({
                abi: vaultAbi,
                functionName: "deposit",
                args: [amount, safe],
              }),
            },
          );
        }
      } else if (where.kind === "morpho" && wantAll) {
        /* read the shares again right before sending, so the exit leaves nothing */
        const shares = (await client.readContract({
          address: where.id as Address,
          abi: vaultAbi,
          functionName: "balanceOf",
          args: [safe],
        })) as bigint;
        if (shares === 0n) throw new Error("Nothing deposited here yet.");
        calls.push({
          to: where.id as Address,
          data: encodeFunctionData({
            abi: vaultAbi,
            functionName: "redeem",
            args: [shares, safe, safe],
          }),
        });
      } else {
        const amountOut = wantAll ? maxUint256 : amount;
        if (where.kind === "aave") {
          calls.push({
            to: AAVE_POOL,
            data: encodeFunctionData({
              abi: aavePoolAbi,
              functionName: "withdraw",
              args: [USDC, amountOut, safe],
            }),
          });
        } else if (where.kind === "compound") {
          calls.push({
            to: COMET,
            data: encodeFunctionData({
              abi: cometAbi,
              functionName: "withdraw",
              args: [USDC, amountOut],
            }),
          });
        } else {
          calls.push({
            to: where.id as Address,
            data: encodeFunctionData({
              abi: vaultAbi,
              functionName: "withdraw",
              args: [amount, safe, safe],
            }),
          });
        }
      }

      await send(calls);
      setMsg({
        ok: true,
        text:
          mode === "deposit"
            ? `Deposited ${formatUnits(amount, 6)} USDC into ${where.name}.`
            : wantAll
              ? `Withdrew everything from ${where.name}.`
              : `Withdrew ${formatUnits(amount, 6)} USDC from ${where.name}.`,
      });
      setAmt("");
      setAll(false);
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        In your wallet: <b data-test="wallet-balance">{formatUnits(walletUsdc, 6)} USDC</b>
      </p>
      <p className="fine">
        ≈ ${(Number(formatUnits(walletUsdc, 6))).toFixed(2)} · gas:{" "}
        <b data-test="eth-balance">{formatUnits(ethBal, 18)} ETH</b>
        {ethPrice > 0
          ? ` (≈ $${(Number(formatUnits(ethBal, 18)) * ethPrice).toFixed(2)})`
          : " (price unavailable)"}
      </p>

      <h2>Best rate on USDC</h2>
      <div data-test="sources">
        <Rows>
          {list.map((s) => (
            <Row
              key={s.id}
              title={s.name}
              sub={
                s.kind === "morpho"
                  ? "Morpho vault · ERC-4626"
                  : s.kind === "aave"
                    ? "Aave v3 Pool"
                    : "Compound v3 Comet"
              }
              right={<b data-test={`rate-${s.id}`}>{apyText(s.apy)}</b>}
              rightSub="yearly"
              on={pickedId === s.id}
              onClick={() => {
                setSel(s.kind);
                setSelAddr(s.kind === "morpho" ? s.id : null);
                setAmt("");
                setAll(false);
                setMsg(null);
              }}
              data-test="source"
              data-id={s.id}
            />
          ))}
        </Rows>
      </div>
      {vaults.isError && <p className="err">Morpho vault list could not be loaded.</p>}
      {list.length <= 2 && !vaults.isError && <p className="fine">Looking for Morpho USDC vaults…</p>}

      {picked && (
        <>
          <h2>{picked.name}</h2>
          <KV
            rows={[
              ["Today's rate", apyText(picked.apy)],
              [
                "You have",
                <b key="p" data-test="position">
                  {formatUnits(posAssets, 6)} USDC
                </b>,
              ],
              ["Also in wallet", `${formatUnits(walletUsdc, 6)} USDC`],
            ]}
          />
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
              setAmt(formatUnits(posAssets, 6));
              setAll(true);
            }}
            pillOff={posAssets === 0n}
            data-test="amount"
          />
          {badInput && <p className="err">Not a valid USDC amount.</p>}
          <div style={{ display: "flex", gap: 8 }}>
            <Go
              onClick={() => run("deposit")}
              busy={busy === "deposit"}
              disabled={!!depositProblem}
              data-test="deposit"
            >
              Deposit
            </Go>
            <Go
              onClick={() => run("withdraw")}
              busy={busy === "withdraw"}
              disabled={!!withdrawProblem}
              data-test="withdraw"
            >
              Withdraw
            </Go>
          </div>
          <p className="fine">
            Max fills the box with what you have deposited here, and withdrawing that takes the whole
            position out. Approvals are for the exact amount, sent in one request with the deposit.
          </p>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

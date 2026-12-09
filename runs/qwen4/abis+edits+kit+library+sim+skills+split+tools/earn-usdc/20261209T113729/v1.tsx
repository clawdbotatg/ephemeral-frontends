import { useEffect, useMemo, useState } from "react";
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
import { Box, Gate, Go, Only, Result, Row, Rows } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

/* ---------- Base, checked on chain ---------- */

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const AAVE_POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AAVE_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // position
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F"; // position

const aaveAbi = [
  {
    name: "getReserveData",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      {
        name: "res",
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
  {
    name: "supply",
    type: "function",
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
    name: "withdraw",
    type: "function",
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
    name: "balanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "supply",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    name: "withdraw",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    name: "getUtilization",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "getSupplyRate",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "utilization", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const vaultAbi = [
  {
    name: "asset",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    name: "balanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "convertToAssets",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "shares", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "deposit",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "withdraw",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "redeem",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "shares", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const approve = (to: Address, amount: bigint): Call => ({
  to: USDC,
  data: encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [to, amount],
  }),
});

/* ---------- helpers ---------- */

function pct(fraction: number | null | undefined): string | null {
  if (fraction === null || fraction === undefined || !isFinite(fraction)) return null;
  return `${(fraction * 100).toFixed(2)}%`;
}

type Kind = "aave" | "compound" | "vault";
type Place = {
  id: string;
  name: string;
  kind: Kind;
  address: Address; // spender for approve, vault address
  rate: number | null;
};

const MORPHO_QUERY = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy}}}}`;

/* ---------- app ---------- */

export default function App() {
  return (
    <Gate title="Best USDC rate on Base">
      {({ address, chainId }) =>
        chainId === 8453 ? (
          <Yield safe={address} />
        ) : (
          <Only app="Best USDC rate" nets={[8453]} />
        )
      }
    </Gate>
  );
}

function Yield({ safe }: { safe: Address }) {
  const client = useClient();
  const [picked, setPicked] = useState<string | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const wallet = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  /* Aave + Compound rates, read on chain */
  const lending = useQuery({
    queryKey: ["lending-rates", safe],
    queryFn: async () => {
      let aave: number | null = null;
      let compound: number | null = null;
      try {
        const rd = await client.readContract({
          address: AAVE_POOL,
          abi: aaveAbi,
          functionName: "getReserveData",
          args: [USDC],
        });
        aave = Number(rd.currentLiquidityRate) / 1e27; // ray
      } catch {}
      try {
        const util = await client.readContract({
          address: COMET,
          abi: cometAbi,
          functionName: "getUtilization",
        });
        const perSecond = await client.readContract({
          address: COMET,
          abi: cometAbi,
          functionName: "getSupplyRate",
          args: [util],
        });
        compound = (Number(perSecond) / 1e18) * 31_536_000;
      } catch {}
      return { aave, compound };
    },
  });

  /* Morpho's biggest USDC vaults, from Morpho's API, each verified on chain */
  const vaults = useQuery({
    queryKey: ["morpho-vaults"],
    queryFn: async (): Promise<Place[]> => {
      const res = await fetch("https://api.morpho.org/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query: MORPHO_QUERY,
          variables: { c: [8453], a: [USDC], n: 6 },
        }),
      });
      if (!res.ok) throw new Error("vault list");
      const json = (await res.json()) as {
        data?: {
          vaults?: {
            items?: { address: string; name: string; state?: { netApy: number | null } }[];
          }[];
        };
      };
      const items = json.data?.vaults?.[0]?.items ?? [];
      const out: Place[] = [];
      for (const it of items.slice(0, 6)) {
        let addr: Address;
        try {
          addr = it.address as Address;
          const asset = await client.readContract({
            address: addr,
            abi: vaultAbi,
            functionName: "asset",
          });
          if (asset.toLowerCase() !== USDC.toLowerCase()) continue;
        } catch {
          continue;
        }
        out.push({
          id: addr,
          name: it.name || `Vault ${addr.slice(0, 6)}`,
          kind: "vault",
          address: addr,
          rate: it.state?.netApy ?? null,
        });
      }
      return out;
    },
  });

  const places = useMemo<Place[]>(() => {
    const out: Place[] = [];
    const l = lending.data;
    if (l?.aave !== null && l?.aave !== undefined)
      out.push({ id: "aave", name: "Aave v3", kind: "aave", address: AAVE_POOL, rate: l.aave });
    if (l?.compound !== null && l?.compound !== undefined)
      out.push({
        id: "compound",
        name: "Compound v3",
        kind: "compound",
        address: COMET,
        rate: l.compound,
      });
    for (const v of vaults.data ?? []) out.push(v);
    return out.sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1));
  }, [lending.data, vaults.data]);

  /* pick the best one when the list arrives */
  useEffect(() => {
    if (!picked && places.length > 0) setPicked(places[0].id);
  }, [picked, places]);

  const place = places.find((p) => p.id === picked) ?? null;
  const isVault = place?.kind === "vault";

  const shares = useReadContract({
    address: isVault ? (place!.address as Address) : undefined,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: [safe],
    query: { enabled: !!isVault },
  });
  const vaultAssets = useReadContract({
    address: isVault ? (place!.address as Address) : undefined,
    abi: vaultAbi,
    functionName: "convertToAssets",
    args: [(shares.data ?? 0n) as bigint],
    query: { enabled: !!isVault && shares.data !== undefined },
  });
  const aavePos = useReadContract({
    address: place?.kind === "aave" ? AAVE_USDC : undefined,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
    query: { enabled: place?.kind === "aave" },
  });
  const cometPos = useReadContract({
    address: place?.kind === "compound" ? COMET : undefined,
    abi: cometAbi,
    functionName: "balanceOf",
    args: [safe],
    query: { enabled: place?.kind === "compound" },
  });

  const position = isVault ? (vaultAssets.data ?? 0n) : place?.kind === "aave" ? (aavePos.data ?? 0n) : place?.kind === "compound" ? (cometPos.data ?? 0n) : 0n;

  let amount = 0n;
  let badAmount: string | null = null;
  const text = amt.trim();
  if (text) {
    try {
      amount = parseUnits(text, 6);
    } catch {
      badAmount = "Use a number like 1.5.";
    }
  }

  const have = wallet.data ?? 0n;
  const problems = {
    deposit:
      !place ? "Pick a place." : amount <= 0n ? "Enter an amount." : amount > have ? "Not enough USDC in the wallet." : null,
    withdraw:
      !place ? "Pick a place." : amount <= 0n ? "Enter an amount." : amount > position ? "More than you have deposited." : null,
  };

  function refreshAll() {
    void wallet.refetch();
    void lending.refetch();
    void vaults.refetch();
    void shares.refetch();
    void vaultAssets.refetch();
    void aavePos.refetch();
    void cometPos.refetch();
  }

  async function run(calls: Call[], done: string) {
    setBusy(true);
    setMsg(null);
    try {
      await send(calls);
      setMsg({ ok: true, text: done });
      refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function doDeposit() {
    if (!place || problems.deposit) return;
    const target = place.address;
    const calls: Call[] = [
      approve(target, amount),
      place.kind === "aave"
        ? {
            to: AAVE_POOL,
            data: encodeFunctionData({
              abi: aaveAbi,
              functionName: "supply",
              args: [USDC, amount, safe, 0],
            }),
          }
        : place.kind === "compound"
        ? {
            to: COMET,
            data: encodeFunctionData({
              abi: cometAbi,
              functionName: "supply",
              args: [USDC, amount],
            }),
          }
        : {
            to: target,
            data: encodeFunctionData({
              abi: vaultAbi,
              functionName: "deposit",
              args: [amount, safe],
            }),
          },
    ];
    await run(calls, `Deposited ${text} USDC into ${place.name}.`);
  }

  async function doWithdraw() {
    if (!place || problems.withdraw) return;
    const target = place.address;

    // taking everything: use the protocol's "all" call so no dust is left behind
    if (all) {
      if (place.kind === "vault") {
        try {
          const whole = await client.readContract({
            address: target,
            abi: vaultAbi,
            functionName: "balanceOf",
            args: [safe],
          });
          await run(
            [
              {
                to: target,
                data: encodeFunctionData({
                  abi: vaultAbi,
                  functionName: "redeem",
                  args: [whole, safe, safe],
                }),
              },
            ],
            "Withdrew everything."
          );
          setAmt("");
          setAll(false);
          return;
        } catch (e) {
          setMsg({ ok: false, text: errText(e) });
          return;
        }
      }
      const calls: Call[] =
        place.kind === "aave"
          ? [
              {
                to: AAVE_POOL,
                data: encodeFunctionData({
                  abi: aaveAbi,
                  functionName: "withdraw",
                  args: [USDC, maxUint256, safe],
                }),
              },
            ]
          : [
              {
                to: COMET,
                data: encodeFunctionData({
                  abi: cometAbi,
                  functionName: "withdraw",
                  args: [USDC, maxUint256],
                }),
              },
            ];
      await run(calls, "Withdrew everything.");
      setAmt("");
      setAll(false);
      return;
    }

    const calls: Call[] =
      place.kind === "aave"
        ? [
            {
              to: AAVE_POOL,
              data: encodeFunctionData({
                abi: aaveAbi,
                functionName: "withdraw",
                args: [USDC, amount, safe],
              }),
            },
          ]
        : place.kind === "compound"
        ? [
            {
              to: COMET,
              data: encodeFunctionData({
                abi: cometAbi,
                functionName: "withdraw",
                args: [USDC, amount],
              }),
            },
          ]
        : [
            {
              to: target,
              data: encodeFunctionData({
                abi: vaultAbi,
                functionName: "withdraw",
                args: [amount, safe, safe],
              }),
            },
          ];
    await run(calls, `Withdrew ${text} USDC from ${place.name}.`);
  }

  const busyDeposit = busy && !!problems.deposit === false ? busy : busy;

  return (
    <div className="stack">
      <p className="fine">
        You have <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b> (≈ $
        {Number(formatUnits(have, 6)).toFixed(2)})
      </p>

      {lending.isError && vaults.isError && (
        <p className="err">Could not load rates.</p>
      )}

      <h2>Best rate</h2>
      <Rows>
        {places.length === 0 && (
          <p className="fine">
            {lending.isLoading || vaults.isLoading ? "Loading rates…" : "No places found."}
          </p>
        )}
        {places.map((p) => (
          <Row
            key={p.id}
            title={p.name}
            right={pct(p.rate) ?? "—"}
            rightSub={p.rate === null ? "no rate" : "APY"}
            on={p.id === picked}
            onClick={() => {
              setPicked(p.id);
              setAmt("");
              setAll(false);
              setMsg(null);
            }}
            data-test="source"
            data-id={p.id}
          />
        ))}
      </Rows>

      {place && (
        <>
          <h2>{place.name}</h2>
          <p className="fine">
            <b data-test="position">{formatUnits(position, 6)} USDC</b> deposited here (≈ $
            {Number(formatUnits(position, 6)).toFixed(2)})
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
            pillOff={position === 0n}
            data-test="amount"
          />

          {badAmount && <p className="err">{badAmount}</p>}

          <div className="stack">
            <Go onClick={doDeposit} busy={busyDeposit} disabled={!!problems.deposit} data-test="deposit">
              Deposit
            </Go>
            <Go onClick={doWithdraw} busy={busyDeposit} disabled={!!problems.withdraw} data-test="withdraw">
              Withdraw
            </Go>
          </div>

          {problems.deposit && !amt && (
            <p className="fine">Type an amount to deposit (you have {formatUnits(have, 6)} USDC).</p>
          )}
          {amt && problems.withdraw && !badAmount && (
            <p className="fine">{problems.withdraw}</p>
          )}
          {all && amount > 0n && (
            <p className="fine">Withdrawing everything leaves nothing behind.</p>
          )}
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

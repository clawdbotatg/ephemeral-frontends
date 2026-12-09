import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  type Address,
} from "viem";
import { useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, Only, Result, Row, Rows } from "./ui";
import { errText, send, useClient } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const AAVE_POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AAVE_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aBasUSDC, 6 dec
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F";

const SECONDS_YEAR = 31_536_000n;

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
        internalType: "struct UserConfigurationReserveData",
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
    inputs: [{ name: "", type: "address" }],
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
    inputs: [{ name: "", type: "uint256" }],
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

/** Integer math only: "1.5" → 1_500_000n. Null when it is not a 6-decimal amount. */
function parse6(s: string): bigint | null {
  const t = s.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  if (frac.length > 6) return null;
  return BigInt(whole) * 1000000n + BigInt(frac.padEnd(6, "0"));
}

function pct(v: number | null): string {
  return v === null || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(2)}%`;
}

type Kind = "aave" | "compound" | "morpho";
type Source = { id: string; name: string; sub?: string; apy: number | null; kind: Kind };
type Vault = { address: Address; name: string; apy: number | null };

export default function App() {
  return (
    <Gate title="Best USDC rate">
      {({ address, chainId }) =>
        chainId === 8453 ? <Main safe={address} /> : <Only app="Best USDC rate" nets={[8453]} />
      }
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();

  const bal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  // Aave: currentLiquidityRate is ray.
  const aaveRate = useReadContract({
    address: AAVE_POOL,
    abi: poolAbi,
    functionName: "getReserveData",
    args: [USDC],
  });

  // Compound: per-second rate, needs the live utilization first.
  const compRate = useQuery({
    queryKey: ["compound-rate", COMET],
    queryFn: async () => {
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
      return (Number(perSec) / 1e18) * Number(SECONDS_YEAR);
    },
    staleTime: 60_000,
  });

  // Morpho: the vault list only exists in their API. Verify every address on chain.
  const vaults = useQuery({
    queryKey: ["morpho-vaults", USDC],
    queryFn: async (): Promise<Vault[]> => {
      const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
      const res = await fetch("https://api.morpho.org/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }),
      });
      if (!res.ok) throw new Error("Morpho API is unavailable.");
      const json = (await res.json()) as {
        data?: { vaults?: { items?: { address?: string; name?: string; state?: { netApy?: number | null } }[] } };
      };
      const items = json.data?.vaults?.items ?? [];
      const kept: Vault[] = [];
      for (const it of items) {
        if (!it.address) continue;
        const address = it.address as Address;
        try {
          const asset = (await client.readContract({
            address,
            abi: vaultAbi,
            functionName: "asset",
          })) as Address;
          if (asset.toLowerCase() !== USDC.toLowerCase()) continue;
        } catch {
          continue;
        }
        kept.push({
          address,
          name: it.name?.trim() || "USDC vault",
          apy: typeof it.state?.netApy === "number" ? it.state.netApy : null,
        });
      }
      return kept;
    },
    staleTime: 120_000,
  });

  const morphoSources: Source[] = (vaults.data ?? []).map((v): Source => ({
    id: v.address,
    name: v.name,
    sub: "Morpho vault",
    kind: "morpho",
    apy: v.apy,
  }));

  const aaveApy: number | null =
    aaveRate.data !== undefined && aaveRate.data !== null
      ? Number(aaveRate.data.currentLiquidityRate) / 1e27
      : null;

  const base: Source[] = [
    { id: "aave", name: "Aave v3", sub: "aBasUSDC", kind: "aave", apy: aaveApy },
    {
      id: "compound",
      name: "Compound v3",
      sub: "cUSDCv3",
      kind: "compound",
      apy: compRate.data ?? null,
    },
  ];

  const sources: Source[] = [...base, ...morphoSources].sort(
    (a, b) => (b.apy ?? -1) - (a.apy ?? -1),
  );

  const [pickedId, setPickedId] = useState<string | null>(null);
  const picked = sources.find((s) => s.id === pickedId) ?? sources[0] ?? null;
  const vaultAddress = picked?.kind === "morpho" ? (picked.id as Address) : undefined;

  const aavePos = useReadContract({
    address: AAVE_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const compPos = useReadContract({
    address: COMET,
    abi: cometAbi,
    functionName: "balanceOf",
    args: [safe],
  });
  const morphoPos = useQuery({
    queryKey: ["morpho-pos", vaultAddress, safe],
    enabled: vaultAddress !== undefined,
    queryFn: async () => {
      const shares = await client.readContract({
        address: vaultAddress as Address,
        abi: vaultAbi,
        functionName: "balanceOf",
        args: [safe],
      });
      const assets = await client.readContract({
        address: vaultAddress as Address,
        abi: vaultAbi,
        functionName: "convertToAssets",
        args: [shares],
      });
      return { shares, assets };
    },
  });

  const have = bal.data ?? 0n;
  const position =
    picked?.kind === "aave"
      ? (aavePos.data ?? 0n)
      : picked?.kind === "compound"
        ? (compPos.data ?? 0n)
        : (morphoPos.data?.assets ?? 0n);

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const amount = parse6(amt);
  const typed = amt.trim().length > 0;

  const depositProblem =
    amount === null
      ? typed
        ? "Enter a number with up to 6 decimals."
        : null
      : amount <= 0n
        ? "Enter an amount."
        : amount > have
          ? "Not enough USDC in the wallet."
          : null;

  const withdrawProblem =
    amount === null
      ? typed
        ? "Enter a number with up to 6 decimals."
        : null
      : amount <= 0n
        ? "Enter an amount."
        : amount > position
          ? "That is more than your position."
          : null;

  async function refresh() {
    await Promise.all([
      bal.refetch(),
      aavePos.refetch(),
      compPos.refetch(),
      morphoPos.refetch(),
      aaveRate.refetch(),
      compRate.refetch(),
    ]);
  }

  async function deposit() {
    if (!picked || depositProblem || amount === null) return;
    setBusy(true);
    setMsg(null);
    try {
      const approve = {
        to: USDC,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: "approve",
          args: [spender(picked.kind, vaultAddress), amount],
        }),
      };
      if (picked.kind === "aave") {
        await send([
          approve,
          {
            to: AAVE_POOL,
            data: encodeFunctionData({
              abi: poolAbi,
              functionName: "supply",
              args: [USDC, amount, safe, 0],
            }),
          },
        ]);
      } else if (picked.kind === "compound") {
        await send([
          approve,
          {
            to: COMET,
            data: encodeFunctionData({
              abi: cometAbi,
              functionName: "supply",
              args: [USDC, amount],
            }),
          },
        ]);
      } else {
        await send([
          approve,
          {
            to: picked.id as Address,
            data: encodeFunctionData({
              abi: vaultAbi,
              functionName: "deposit",
              args: [amount, safe],
            }),
          },
        ]);
      }
      setMsg({ ok: true, text: `Deposited ${amt} USDC into ${picked.name}.` });
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!picked || withdrawProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      if (picked.kind === "aave") {
        await send([
          {
            to: AAVE_POOL,
            data: encodeFunctionData({
              abi: poolAbi,
              functionName: "withdraw",
              args: [USDC, all ? maxUint256 : (amount as bigint), safe],
            }),
          },
        ]);
      } else if (picked.kind === "compound") {
        await send([
          {
            to: COMET,
            data: encodeFunctionData({
              abi: cometAbi,
              functionName: "withdraw",
              args: [USDC, all ? maxUint256 : (amount as bigint)],
            }),
          },
        ]);
      } else {
        // Read the shares right before sending so nothing is left behind.
        const shares = (await client.readContract({
          address: picked.id as Address,
          abi: vaultAbi,
          functionName: "balanceOf",
          args: [safe],
        })) as bigint;
        if (all) {
          if (shares === 0n) throw new Error("You have nothing in this vault.");
          await send([
            {
              to: picked.id as Address,
              data: encodeFunctionData({
                abi: vaultAbi,
                functionName: "redeem",
                args: [shares, safe, safe],
              }),
            },
          ]);
        } else {
          await send([
            {
              to: picked.id as Address,
              data: encodeFunctionData({
                abi: vaultAbi,
                functionName: "withdraw",
                args: [amount as bigint, safe, safe],
              }),
            },
          ]);
        }
      }
      setMsg({
        ok: true,
        text: all
          ? `Withdrew everything from ${picked.name}.`
          : `Withdrew ${amt} USDC from ${picked.name}.`,
      });
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        Your wallet holds <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>

      <h2>Best USDC rate</h2>
      {vaults.isError && <p className="fine">Morpho vault list could not load.</p>}
      <Rows>
        {sources.map((s) => (
          <Row
            key={s.id}
            title={s.name}
            sub={s.sub}
            right={pct(s.apy)}
            on={picked?.id === s.id}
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
      {sources.length === 0 && <p className="fine">Loading rates…</p>}

      {picked && (
        <>
          <h2>{picked.name}</h2>
          <p className="fine">
            You have <b data-test="position">{formatUnits(position, 6)} USDC</b> here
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
            pillOff={position === 0n}
            onPill={() => {
              setAmt(formatUnits(position, 6));
              setAll(true);
            }}
            data-test="amount"
          />

          <Go onClick={deposit} busy={busy} disabled={!!depositProblem || !picked} data-test="deposit">
            Deposit
          </Go>
          <Go
            onClick={withdraw}
            busy={busy}
            disabled={!!withdrawProblem || position === 0n}
            data-test="withdraw"
          >
            Withdraw
          </Go>

          <div data-test="result">
            <Result msg={msg} />
          </div>
        </>
      )}
    </div>
  );
}

function spender(kind: Kind, vaultAddress: Address | undefined): Address {
  if (kind === "aave") return AAVE_POOL;
  if (kind === "compound") return COMET;
  return vaultAddress as Address;
}

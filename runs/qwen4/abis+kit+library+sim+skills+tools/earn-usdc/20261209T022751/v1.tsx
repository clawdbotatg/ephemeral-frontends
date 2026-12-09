import { useMemo, useState } from "react";
import {
  erc20Abi,
  encodeFunctionData,
  formatUnits,
  isAddress,
  maxUint256,
  parseUnits,
  type Address,
} from "viem";
import { useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { erc4626Abi } from "viem";
import { Box, Gate, Go, KV, Only, Result, Rows, Row } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const AAVE_POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AAVE_AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB";
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F";

type Place = {
  id: string; // "aave" | "compound" | vault address
  name: string;
  apyPct: number; // e.g. 4.21
  pos: bigint; // 6-dec USDC in the place
  maxCalls: (safe: Address) => Call[];
  calls: (safe: Address, amount: bigint) => Call[];
};

const approveCall = (spender: Address, amount: bigint): Call => ({
  to: USDC,
  data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }),
});

function pct(p: bigint): number {
  // 27-dec ray-ish -> percent
  return Number((p * 10_000n) / 10n ** 27n) / 100;
}

export default function App() {
  return (
    <Gate title="Best USDC rate">
      {({ address, chainId }) =>
        chainId === 8453 ? <Finder safe={address} /> : <Only app="Best USDC rate" nets={[8453]} />
      }
    </Gate>
  );
}

function Finder({ safe }: { safe: Address }) {
  const client = useClient();

  // Wallet's USDC balance
  const walletBal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  // Aave rate
  const aaveRate = useReadContract({
    address: AAVE_POOL,
    abi: [
      {
        inputs: [{ internalType: "address", name: "asset", type: "address" }],
        name: "getReserveData",
        outputs: [
          {
            components: [
              { internalType: "uint256", name: "configuration", type: "uint256" },
              { internalType: "uint128", name: "liquidityIndex", type: "uint128" },
              { internalType: "uint128", name: "currentLiquidityRate", type: "uint128" },
              { internalType: "uint128", name: "currentVariableBorrowRate", type: "uint128" },
              { internalType: "uint128", name: "currentStaticBorrowRate", type: "uint128" },
              { internalType: "uint128", name: "averageStableBorrowRate", type: "uint128" },
              { internalType: "uint40", name: "lastUpdateTimestamp", type: "uint40" },
              { internalType: "uint16", name: "id", type: "uint16" },
              { internalType: "address", name: "aTokenAddress", type: "address" },
              { internalType: "address", name: "stableDebtTokenAddress", type: "address" },
              { internalType: "address", name: "variableDebtTokenAddress", type: "address" },
              { internalType: "address", name: "interestRateStrategyAddress", type: "address" },
              { internalType: "uint128", name: "accruedToTreasury", type: "uint128" },
              { internalType: "uint128", name: "unbacked", type: "uint128" },
              { internalType: "uint128", name: "isolationModeTotalDebt", type: "uint128" },
            ],
            internalType: "ReserveData",
            name: "",
            type: "tuple",
          },
        ],
        stateMutability: "view",
        type: "function",
      },
    ],
    functionName: "getReserveData",
    args: [USDC],
  });

  // Compound rate
  const compoundRate = useQuery({
    queryKey: ["compound-rate"],
    queryFn: async () => {
      const util = (await client.readContract({
        address: COMET,
        abi: [
          { inputs: [], name: "getUtilization", outputs: [{ type: "uint256" }], stateMutability: "view", type: "function" },
          { inputs: [{ name: "utilization", type: "uint256" }], name: "getSupplyRate", outputs: [{ type: "uint64" }], stateMutability: "view", type: "function" },
        ],
        functionName: "getUtilization",
      })) as bigint;
      const r = (await client.readContract({
        address: COMET,
        abi: [
          { inputs: [{ name: "utilization", type: "uint256" }], name: "getSupplyRate", outputs: [{ type: "uint64" }], stateMutability: "view", type: "function" },
        ],
        functionName: "getSupplyRate",
        args: [util],
      })) as bigint;
      return Number(r) / 1e18 * 31_536_000 * 100; // percent
    },
  });

  // Morpho vault list (fetch), each address then verified on chain
  const vaults = useQuery({
    queryKey: ["morpho-vaults"],
    queryFn: async () => {
      const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{netApy}}}}`;
      const res = await fetch("https://api.morpho.org/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }),
      });
      const json = await res.json();
      const items: { address: string; name: string; state: { netApy: number | null } }[] =
        json?.data?.vaults?.items ?? [];
      const keep: { address: string; name: string; apyPct: number }[] = [];
      for (const it of items) {
        if (!isAddress(it.address)) continue;
        const asset = (await client.readContract({
          address: it.address as Address,
          abi: erc20Abi,
          functionName: "asset",
        })) as Address;
        if (asset.toLowerCase() !== USDC.toLowerCase()) continue;
        keep.push({ address: it.address, name: it.name || "USDC vault", apyPct: (it.state?.netApy ?? 0) * 100 });
      }
      return keep;
    },
  });

  // Aave position: aUSDC balanceOf(safe) — 6 decimals
  const aavePos = useReadContract({
    address: AAVE_AUSDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  // Compound position: comet.balanceOf(safe) — 6 decimals
  const compoundPos = useReadContract({
    address: COMET,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  // Morpho positions: shares -> assets, for every vault
  const morphoPos = useQuery({
    queryKey: ["morpho-pos", safe, vaults.data?.map((v) => v.address).join(",")],
    queryFn: async () => {
      const out: Record<string, bigint> = {};
      for (const v of vaults.data ?? []) {
        const shares = (await client.readContract({
          address: v.address as Address,
          abi: erc4626Abi,
          functionName: "balanceOf",
          args: [safe],
        })) as bigint;
        const assets = (await client.readContract({
          address: v.address as Address,
          abi: erc4626Abi,
          functionName: "convertToAssets",
          args: [shares],
        })) as bigint;
        out[v.address.toLowerCase()] = assets;
      }
      return out;
    },
  });

  const refresh = () => {
    walletBal.refetch();
    aaveRate.refetch();
    compoundRate.refetch();
    vaults.refetch();
    aavePos.refetch();
    compoundPos.refetch();
    morphoPos.refetch();
  };

  const places: Place[] = useMemo(() => {
    const list: Place[] = [];
    const aavePctVal = aaveRate.data ? pct(aaveRate.data[2]) : 0;
    list.push({
      id: "aave",
      name: "Aave v3",
      apyPct: aavePctVal,
      pos: aavePos.data ?? 0n,
      maxCalls: () => [
        {
          to: AAVE_POOL,
          data: encodeFunctionData({
            abi: [
              {
                inputs: [
                  { name: "asset", type: "address" },
                  { name: "amount", type: "uint256" },
                  { name: "to", type: "address" },
                ],
                name: "withdraw",
                outputs: [],
                stateMutability: "nonpayable",
                type: "function",
              },
            ],
            functionName: "withdraw",
            args: [USDC, maxUint256, safe],
          }),
        },
      ],
      calls: (amount) => [
        approveCall(AAVE_POOL, amount),
        {
          to: AAVE_POOL,
          data: encodeFunctionData({
            abi: [
              {
                inputs: [
                  { name: "asset", type: "address" },
                  { name: "amount", type: "uint256" },
                  { name: "onBehalfOf", type: "address" },
                  { name: "referral", type: "uint16" },
                ],
                name: "supply",
                outputs: [],
                stateMutability: "nonpayable",
                type: "function",
              },
            ],
            functionName: "supply",
            args: [USDC, amount, safe, 0],
          }),
        },
      ],
    });
    list.push({
      id: "compound",
      name: "Compound v3",
      apyPct: compoundRate.data ?? 0,
      pos: compoundPos.data ?? 0n,
      maxCalls: () => [
        {
          to: COMET,
          data: encodeFunctionData({
            abi: [
              {
                inputs: [
                  { name: "asset", type: "address" },
                  { name: "amount", type: "uint256" },
                ],
                name: "withdraw",
                outputs: [],
                stateMutability: "nonpayable",
                type: "function",
              },
            ],
            functionName: "withdraw",
            args: [USDC, maxUint256],
          }),
        },
      ],
      calls: (amount) => [
        approveCall(COMET, amount),
        {
          to: COMET,
          data: encodeFunctionData({
            abi: [
              {
                inputs: [
                  { name: "asset", type: "address" },
                  { name: "amount", type: "uint256" },
                ],
                name: "supply",
                outputs: [],
                stateMutability: "nonpayable",
                type: "function",
              },
            ],
            functionName: "supply",
            args: [USDC, amount],
          }),
        },
      ],
    });
    for (const v of vaults.data ?? []) {
      const addr = v.address as Address;
      list.push({
        id: addr,
        name: v.name,
        apyPct: v.apyPct,
        pos: morphoPos.data?.[addr.toLowerCase()] ?? 0n,
        maxCalls: () => [
          {
            to: addr,
            data: encodeFunctionData({
              abi: erc4626Abi,
              functionName: "redeem",
              args: [maxUint256, safe, safe],
            }),
          },
        ],
        calls: (amount) => [
          approveCall(addr, amount),
          {
            to: addr,
            data: encodeFunctionData({ abi: erc4626Abi, functionName: "deposit", args: [amount, safe] }),
          },
        ],
      });
    }
    list.sort((a, b) => b.apyPct - a.apyPct);
    return list;
  }, [aaveRate.data, compoundRate.data, vaults.data, aavePos.data, compoundPos.data, morphoPos.data, safe]);

  const [picked, setPicked] = useState<string | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const place = places.find((p) => p.id === picked) ?? null;

  let amount = 0n;
  try {
    amount = parseUnits(amt, 6);
  } catch {}
  const have = walletBal.data ?? 0n;

  let problem: string | null = null;
  if (!place) problem = "Pick a place above.";
  else if (!/^\d+(\.\d{1,6})?$/.test(amt.trim())) problem = "Enter a valid USDC amount.";
  else if (!all && amount <= 0n) problem = "Enter an amount.";
  else if (!all && amount > have) problem = "Not enough USDC in your wallet.";

  async function doSend(what: "deposit" | "withdraw") {
    if (!place) return;
    setBusy(true);
    setMsg(null);
    try {
      // Read the exact state fresh, right before sending, so Max leaves nothing behind.
      const calls: Call[] =
        what === "deposit"
          ? place.calls(safe, amount)
          : place.maxCalls(safe);
      await send(calls);
      setMsg(
        what === "deposit"
          ? { ok: true, text: `Deposited ${amt.trim()} USDC into ${place.name}.` }
          : { ok: true, text: `Withdrew everything from ${place.name}.` }
      );
      setAmt("");
      setAll(false);
      refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const loading =
    aaveRate.isLoading || compoundRate.isFetching || vaults.isFetching || morphoPos.isFetching;

  return (
    <div className="stack">
      <p className="fine">
        You have <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>

      <h2>Best rate today</h2>
      <div data-test="list">
        {loading && places.length === 0 && <p className="fine">Loading rates…</p>}
        <Rows>
          {places.map((p) => (
            <Row
              key={p.id}
              title={p.name}
              right={`${p.apyPct.toFixed(2)}%`}
              on={p.id === picked}
              onClick={() => {
                setPicked(p.id);
                setMsg(null);
                setAmt("");
                setAll(false);
              }}
              data-test="source"
              data-id={p.id}
            />
          ))}
        </Rows>
      </div>

      {place && (
        <>
          <KV
            rows={[
              [
                "You have in " + place.name,
                <b key="pos" data-test="position">
                  {formatUnits(place.pos, 6)} USDC
                </b>,
              ],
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
              setAmt(formatUnits(place.pos, 6));
              setAll(true);
            }}
            data-test="amount"
          />
          {amt !== "" && problem && <p className="err">{problem}</p>}
          <div style={{ display: "flex", gap: 8 }}>
            <Go onClick={() => doSend("deposit")} busy={busy} disabled={!!problem} data-test="deposit">
              Deposit
            </Go>
            <Go
              onClick={() => doSend("withdraw")}
              busy={busy}
              disabled={!place || place.pos <= 0n}
              data-test="withdraw"
            >
              Withdraw
            </Go>
          </div>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

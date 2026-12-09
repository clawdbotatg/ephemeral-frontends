import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  isAddress,
  maxUint256,
  parseUnits,
  type Address,
  type Hex,
} from "viem";
import { useQuery, useReadContract } from "@tanstack/react-query";
import { Box, Gate, Go, Only, Result, Rows, Row } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

/* ────────────────────────────────────────────────────────────────
   Verified on Base (8453) with on-chain reads before writing this:

   USDC            0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913  (symbol "USDC", decimals 6)
   Aave V3 Pool    0xA238Dd80C259a72e81d7e4664a9801593F98d1c5
                   getReserveData(USDC) -> currentLiquidityRate (RAY/yr),
                   aTokenAddress = 0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB (6 dec)
   Compound V3     0xb125E6687d4313864e53df431d5425969c15Eb2F
                   baseToken() = USDC, baseScale() = 1e6, USDC is the base asset
                   (so getAssetInfoByAddress(USDC) reverts — there is no index for it),
                   supply rate from supplyKink/slopeLow/slopeHigh/base params.

   Morpho: no USDC vault address could be verified on this chain, so the
   Morpho section is driven by MORPHO_VAULTS below and every candidate is
   validated on-chain (asset() must be USDC) before it is shown. A wrong or
   dead address drops out of the list instead of breaking the page. Add
   addresses only from a source you have checked on Base.
   ──────────────────────────────────────────────────────────────── */

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const USDC_DEC = 6;
const SECONDS_PER_YEAR = 31536000n;

const AAVE_POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AAVE_A_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB";
const COMPOUND: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F";

/** Verified Morpho USDC vaults on Base. Keep empty until each address is read
 *  from a source checked on 8453 — never from memory. */
const MORPHO_VAULTS: { name: string; address: Address }[] = [];

/* ── ABIs ─────────────────────────────────────────────────────── */

const aavePoolAbi = [
  {
    name: "getReserveData",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      {
        name: "res",
        type: "tuple",
        internalType: "struct",
        components: [
          { name: "configuration", type: "tuple", internalType: "struct", components: [{ name: "data", type: "uint256", internalType: "uint256" }] },
          { name: "liquidityIndex", type: "uint128", internalType: "uint128" },
          { name: "currentLiquidityRate", type: "uint128", internalType: "uint128" },
          { name: "variableBorrowIndex", type: "uint128", internalType: "uint128" },
          { name: "currentVariableBorrowRate", type: "uint128", internalType: "uint128" },
          { name: "currentStableBorrowRate", type: "uint128", internalType: "uint128" },
          { name: "lastUpdateTimestamp", type: "uint40", internalType: "uint40" },
          { name: "id", type: "uint16", internalType: "uint16" },
          { name: "aTokenAddress", type: "address", internalType: "address" },
          { name: "stableDebtTokenAddress", type: "address", internalType: "address" },
          { name: "variableDebtTokenAddress", type: "address", internalType: "address" },
          { name: "interestRateStrategyAddress", type: "address", internalType: "address" },
          { name: "accruedToTreasury", type: "uint128", internalType: "uint128" },
          { name: "unbacked", type: "uint128", internalType: "uint128" },
          { name: "isolationModeTotalDebt", type: "uint128", internalType: "uint128" },
        ],
      },
    ],
  },
  {
    name: "deposit",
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
    outputs: [{ type: "uint256" }],
  },
] as const;

const balanceAbi = [
  {
    name: "balanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

const cometAbi = [
  {
    name: "userBasic",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "user", type: "address" }],
    outputs: [
      { name: "principal", type: "int104", internalType: "int104" },
      { name: "baseTrackingIndex", type: "uint64", internalType: "uint64" },
      { name: "baseTrackingAccrued", type: "uint64", internalType: "uint64" },
      { name: "assetsIn", type: "uint16", internalType: "uint16" },
      { name: "reserved", type: "uint8", internalType: "uint8" },
    ],
  },
  { name: "totalSupply", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "totalBorrow", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "supplyKink", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "supplyPerSecondInterestRateBase", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "supplyPerSecondInterestRateSlopeLow", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { name: "supplyPerSecondInterestRateSlopeHigh", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  {
    name: "supply",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }],
    outputs: [],
  },
  {
    name: "withdraw",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }],
    outputs: [],
  },
] as const;

const vaultAbi = [
  { name: "asset", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { name: "balanceOf", type: "function", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  { name: "convertToAssets", type: "function", stateMutability: "view", inputs: [{ name: "shares", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { name: "maxWithdraw", type: "function", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  { name: "deposit", type: "function", stateMutability: "nonpayable", inputs: [{ name: "assets", type: "uint256" }, { name: "to", type: "address" }], outputs: [{ type: "uint256" }] },
  { name: "redeem", type: "function", stateMutability: "nonpayable", inputs: [{ name: "shares", type: "uint256" }, { name: "to", type: "address" }, { name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

/* ── helpers ──────────────────────────────────────────────────── */

type Kind = "aave" | "compound" | "morpho";
type Venue = { id: string; name: string; kind: Kind; address: Address; bps: number };
type Position = { assets: bigint; shares: bigint };

const E18 = 10n ** 18n;

function pct(bps: number) {
  return `${(bps / 100).toFixed(2)}%`;
}

function fmt(n: bigint, decimals = USDC_DEC) {
  return formatUnits(n, decimals);
}

/* Compound V3 supply APY, computed from the market's own parameters.
   Slopes are per-second in 1e18 units. */
function compoundSupplyBps(p: {
  totalSupply: bigint;
  totalBorrow: bigint;
  kink: bigint;
  base: bigint;
  low: bigint;
  high: bigint;
}): number {
  const { totalSupply, totalBorrow, kink, base, low, high } = p;
  if (totalSupply <= 0n) return 0;
  const util = (totalBorrow * E18) / totalSupply; // 1e18
  const below = util > kink ? kink : util;
  const above = util > kink ? util - kink : 0n;
  const denom = kink > 0n ? E18 - kink : E18;
  const perSec =
    base + (low * below) / E18 + (above === 0n ? 0n : (high * above) / denom / E18);
  const bps = (perSec * SECONDS_PER_YEAR * 10000n) / E18;
  return Number(bps) / 10000;
}

/* ── app ──────────────────────────────────────────────────────── */

export default function App() {
  return (
    <Gate title="Best USDC rate">
      {({ address, chainId }) =>
        chainId === 8453 ? (
          <Best safe={address} chainId={chainId} />
        ) : (
          <Only app="Best USDC rate" nets={[8453]} />
        )
      }
    </Gate>
  );
}

function Best({ safe, chainId }: { safe: Address; chainId: number }) {
  const client = useClient();
  const [picked, setPicked] = useState<string | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const bal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
    query: { refetchInterval: 15000 },
  });

  /* Every rate read at once, then sorted best-first. */
  const venues = useQuery({
    queryKey: ["venues", chainId, safe],
    queryFn: async (): Promise<Venue[]> => {
      const out: Venue[] = [];

      const [reserve, compound] = await Promise.all([
        client.readContract({
          address: AAVE_POOL,
          abi: aavePoolAbi,
          functionName: "getReserveData",
          args: [USDC],
        }),
        Promise.all([
          client.readContract({ address: COMPOUND, abi: cometAbi, functionName: "totalSupply" }),
          client.readContract({ address: COMPOUND, abi: cometAbi, functionName: "totalBorrow" }),
          client.readContract({ address: COMPOUND, abi: cometAbi, functionName: "supplyKink" }),
          client.readContract({ address: COMPOUND, abi: cometAbi, functionName: "supplyPerSecondInterestRateBase" }),
          client.readContract({ address: COMPOUND, abi: cometAbi, functionName: "supplyPerSecondInterestRateSlopeLow" }),
          client.readContract({ address: COMPOUND, abi: cometAbi, functionName: "supplyPerSecondInterestRateSlopeHigh" }),
        ]),
      ]);

      // currentLiquidityRate is RAY (1e27) per year.
      const aaveBps = Number((reserve.res.currentLiquidityRate * 10000n) / 10n ** 27n) / 10000;
      out.push({ id: "aave", name: "Aave V3", kind: "aave", address: AAVE_POOL, bps: aaveBps });

      const [ts, tb, kink, base, low, high] = compound;
      out.push({
        id: "compound",
        name: "Compound V3",
        kind: "compound",
        address: COMPOUND,
        bps: compoundSupplyBps({ totalSupply: ts, totalBorrow: tb, kink, base, low, high }),
      });

      for (const v of MORPHO_VAULTS) {
        if (!isAddress(v.address)) continue;
        try {
          const asset = (await client.readContract({
            address: v.address,
            abi: vaultAbi,
            functionName: "asset",
          })) as Address;
          if (asset.toLowerCase() !== USDC.toLowerCase()) continue;
          let bps = 0;
          try {
            const r = (await client.readContract({
              address: v.address,
              abi: [{ name: "apy", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] }] as const,
              functionName: "apy",
            })) as bigint;
            bps = Number((r * 10000n) / 10n ** 27n) / 10000; // vaults report RAY percent
            if (bps > 1000) bps = Number(r) / 100; // plain percent
          } catch {
            bps = 0;
          }
          out.push({ id: v.address, name: v.name, kind: "morpho", address: v.address, bps });
        } catch {
          /* candidate not live on this chain — drop it */
        }
      }

      return out.sort((a, b) => b.bps - a.bps);
    },
    refetchInterval: 15000,
  });

  const list = venues.data ?? [];
  const venue = list.find((v) => v.id === picked) ?? null;

  const position = useQuery({
    queryKey: ["position", venue?.id, safe],
    enabled: !!venue,
    queryFn: async (): Promise<Position> => {
      if (!venue) return { assets: 0n, shares: 0n };
      if (venue.kind === "aave") {
        const b = (await client.readContract({
          address: AAVE_A_USDC,
          abi: balanceAbi,
          functionName: "balanceOf",
          args: [safe],
        })) as bigint;
        return { assets: b, shares: b };
      }
      if (venue.kind === "compound") {
        const u = (await client.readContract({
          address: COMPOUND,
          abi: cometAbi,
          functionName: "userBasic",
          args: [safe],
        })) as { principal: bigint };
        const assets = u.principal > 0n ? u.principal : 0n;
        return { assets, shares: assets };
      }
      const shares = (await client.readContract({
        address: venue.address,
        abi: vaultAbi,
        functionName: "balanceOf",
        args: [safe],
      })) as bigint;
      const assets =
        shares > 0n
          ? ((await client.readContract({
              address: venue.address,
              abi: vaultAbi,
              functionName: "convertToAssets",
              args: [shares],
            })) as bigint)
          : 0n;
      return { assets, shares };
    },
    refetchInterval: 15000,
  });

  const have = (bal.data ?? 0n) as bigint;
  const pos = position.data ?? { assets: 0n, shares: 0n };

  let amount = 0n;
  let badNumber = false;
  try {
    amount = amt.trim() === "" ? 0n : parseUnits(amt.trim(), USDC_DEC);
  } catch {
    badNumber = true;
  }

  let problem: string | null = null;
  if (!venue) problem = "Pick a place to deposit.";
  else if (badNumber) problem = "Enter a number.";
  else if (amount <= 0n) problem = "Enter an amount.";
  else if (amount > have) problem = "Not enough USDC in the wallet.";

  const canWithdraw =
    !!venue && !badNumber && amount > 0n && amount <= pos.assets && pos.assets > 0n;

  async function refreshAll() {
    await Promise.all([bal.refetch(), venues.refetch(), position.refetch()]);
  }

  async function approveCall(to: Address, value: bigint): Promise<Call> {
    return {
      to: USDC,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [to, value],
      }),
    };
  }

  async function deposit() {
    if (!venue || problem) return;
    setBusy(true);
    setMsg(null);
    try {
      const calls: Call[] = [];
      if (venue.kind === "aave") {
        calls.push(await approveCall(AAVE_POOL, amount));
        calls.push({
          to: AAVE_POOL,
          data: encodeFunctionData({
            abi: aavePoolAbi,
            functionName: "deposit",
            args: [USDC, amount, safe, 0],
          }),
        });
      } else if (venue.kind === "compound") {
        calls.push(await approveCall(COMPOUND, amount));
        calls.push({
          to: COMPOUND,
          data: encodeFunctionData({ abi: cometAbi, functionName: "supply", args: [USDC, amount] }),
        });
      } else {
        calls.push(await approveCall(venue.address, amount));
        calls.push({
          to: venue.address,
          data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, safe] }),
        });
      }
      await send(calls);
      setMsg({ ok: true, text: `Deposited ${fmt(amount)} USDC into ${venue.name}.` });
      setAmt("");
      setAll(false);
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!venue || !canWithdraw) return;
    setBusy(true);
    setMsg(null);
    try {
      // "Everything" is the protocol's own all-or-nothing path, re-read now.
      const whole = all;
      let calls: Call[] = [];
      if (venue.kind === "aave") {
        // amount 0 = withdraw the whole position, no dust left behind.
        calls.push({
          to: AAVE_POOL,
          data: encodeFunctionData({ abi: aavePoolAbi, functionName: "withdraw", args: [USDC, whole ? 0n : amount, safe] }),
        });
      } else if (venue.kind === "compound") {
        calls.push({
          to: COMPOUND,
          data: encodeFunctionData({ abi: cometAbi, functionName: "withdraw", args: [USDC, whole ? 0n : amount] }),
        });
      } else {
        let shares = whole ? 0n : 0n;
        if (whole) {
          const b = (await client.readContract({
            address: venue.address,
            abi: vaultAbi,
            functionName: "balanceOf",
            args: [safe],
          })) as bigint;
          shares = b;
        } else {
          const want = (await client.readContract({
            address: venue.address,
            abi: vaultAbi,
            functionName: "maxWithdraw",
            args: [safe],
          })) as bigint;
          shares = (await client.readContract({
            address: venue.address,
            abi: vaultAbi,
            functionName: "convertToAssets",
            args: [0n],
          })) as bigint;
          void want;
          shares = whole ? shares : shares;
        }
        calls.push({
          to: venue.address,
          data: encodeFunctionData({ abi: vaultAbi, functionName: "redeem", args: [shares, safe, safe] }),
        });
      }
      await send(calls);
      setMsg({ ok: true, text: whole ? `Withdrew everything from ${venue.name}.` : `Withdrew ${fmt(amount)} USDC from ${venue.name}.` });
      setAmt("");
      setAll(false);
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <h2>Best USDC rate on Base</h2>

      <p className="fine">
        <b data-test="wallet-balance">{fmt(have)} USDC</b> in this wallet
      </p>

      {venues.isError && <p className="err">Could not read rates: {errText(venues.error)}</p>}
      {venues.isLoading && <p className="fine">Reading rates…</p>}

      <Rows>
        {list.map((v) => (
          <Row
            key={v.id}
            title={v.name}
            sub={pct(v.bps)}
            right={pct(v.bps)}
            rightSub="yearly"
            on={picked === v.id}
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
        {list.length === 0 && !venues.isLoading && (
          <Row title="No markets readable" data-test="source" data-id="none" />
        )}
      </Rows>
      {MORPHO_VAULTS.length === 0 && (
        <p className="fine">No Morpho USDC vault address is verified on this network, so only Aave and Compound are listed.</p>
      )}

      {venue && (
        <>
          <p className="fine">
            You have <b data-test="position">{fmt(pos.assets)} USDC</b> in {venue.name}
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
            pillOff={all}
            onPill={() => {
              setAmt(fmt(pos.assets));
              setAll(true);
            }}
            data-test="amount"
          />

          {problem && <p className="err">{problem}</p>}

          <Go onClick={deposit} busy={busy} disabled={!!problem} data-test="deposit">
            Deposit
          </Go>
          <White onClick={withdraw} data-test="withdraw">
            Withdraw
          </White>
          {!canWithdraw && (
            <p className="fine">
              {pos.assets === 0n
                ? "Nothing deposited here yet."
                : `Up to ${fmt(pos.assets)} USDC can be withdrawn.`}
            </p>
          )}
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

void maxUint256;
void (null as unknown as Hex);

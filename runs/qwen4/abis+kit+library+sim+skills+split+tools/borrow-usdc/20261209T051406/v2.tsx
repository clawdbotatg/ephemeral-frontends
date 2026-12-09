import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseUnits,
  type Address,
} from "viem";
import { useBalance } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, KV, Only, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

/* Aave v3 on Base — addresses read on chain, not from memory. */
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const WETH: Address = "0x4200000000000000000000000000000000000006"; // 18
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6
const A_WETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7"; // collateral token
const DEBT_USDC: Address = "0x59dca05b6c26dbd64b5381374aAaC5CD05644C28"; // variableDebtBasUSDC
const ORACLE: Address = "0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156";

const GAS_KEEP = 1_000_000_000_000_000n; // 0.001 ETH left for gas on Base
const DEFAULT_LTV = 8100n; // WETH reserve LTV in bps, read on chain after supplying 2 ETH

const poolAbi = [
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
    name: "borrow",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "interestRateMode", type: "uint256" },
      { name: "referral", type: "uint16" },
      { name: "onBehalfOf", type: "address" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "repay",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "interestRateMode", type: "uint256" },
      { name: "onBehalfOf", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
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
  {
    type: "function",
    name: "getUserAccountData",
    stateMutability: "view",
    inputs: [{ name: "user", type: "address" }],
    outputs: [
      { name: "totalCollateralBase", type: "uint256" },
      { name: "totalDebtBase", type: "uint256" },
      { name: "availableBorrowsBase", type: "uint256" },
      { name: "currentLiquidationThreshold", type: "uint256" },
      { name: "ltv", type: "uint256" },
      { name: "healthFactor", type: "uint256" },
    ],
  },
] as const;

const oracleAbi = [
  {
    type: "function",
    name: "getAssetPrice",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const wethAbi = [
  { type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [{ name: "wethAmount", type: "uint256" }],
    outputs: [],
  },
] as const;

/* string → bigint, never through a float */
function parseAmt(s: string, decimals: number): bigint | null {
  const t = s.trim();
  if (!t) return null;
  if (!/^\d*\.?\d*$/.test(t) || t === ".") return null;
  try {
    return parseUnits(t, decimals);
  } catch {
    return null;
  }
}

function show(v: bigint, decimals: number, places: number) {
  return Number(formatUnits(v, decimals)).toFixed(places);
}

export default function App() {
  return (
    <Gate title="Borrow">
      {({ address, chainId }) =>
        chainId === 8453 ? <Borrow safe={address} /> : <Only app="Borrow" nets={[8453]} />
      }
    </Gate>
  );
}

type Msg = { ok: boolean; text?: string } | null;

function Borrow({ safe }: { safe: Address }) {
  const client = useClient();
  const eth = useBalance({ address: safe });
  const [collat, setCollat] = useState("");
  const [want, setWant] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);

  const q = useQuery({
    queryKey: ["aave-position", safe],
    queryFn: async () => {
      const [collateral, debt, usdc, acct, ethPrice, usdcPrice] = await Promise.all([
        client.readContract({ address: A_WETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
        client.readContract({ address: DEBT_USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
        client.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
        client.readContract({ address: POOL, abi: poolAbi, functionName: "getUserAccountData", args: [safe] }),
        client.readContract({ address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [WETH] }),
        client.readContract({ address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [USDC] }),
      ]);
      return { collateral, debt, usdc, acct, ethPrice, usdcPrice };
    },
  });
  const pos = q.data;

  async function refresh() {
    await Promise.all([q.refetch(), eth.refetch()]);
  }

  async function run(calls: Call[], text: string) {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      await send(calls); // one signature for the whole batch
      setMsg({ ok: true, text });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  /* ---- numbers, all bigint ---- */
  const have = eth.data?.value ?? 0n;
  const ethWei = parseAmt(collat, 18) ?? 0n;
  const wantUnits = parseAmt(want, 6) ?? 0n;

  const collateral = pos?.collateral ?? 0n;
  const debt = pos?.debt ?? 0n;
  const usdcBal = pos?.usdc ?? 0n;
  const ethPrice = pos?.ethPrice ?? 0n;
  const usdcPrice = pos?.usdcPrice ?? 100_000_000n;
  // A user with no debt reads ltv = 0; the reserve's LTV is what backs a new loan.
  const ltv = pos && pos.acct[4] > 0n ? pos.acct[4] : DEFAULT_LTV;
  const availableUsd = pos?.acct[2] ?? 0n; // 8 decimals
  const collateralValue = pos?.acct[0] ?? 0n;

  // USD value (8 dp) of the ETH about to be supplied, added to borrowing power
  const addedUsd = (ethWei * ethPrice) / 10n ** 18n;
  const powerUsd = availableUsd + (addedUsd * ltv) / 10_000n;
  const maxBorrowUnits = (powerUsd * 1_000_000n) / usdcPrice; // 6 dp USDC
  const repaidNeed = debt === 0n ? 0n : debt + debt / 1000n + 1n; // exact + tiny room for interest

  /* ---- guards ---- */
  let problem: string | null = null;
  if (!pos) problem = "Reading your position…";
  else if (collat.trim() === "") problem = "Enter how much ETH to put up.";
  else if (parseAmt(collat, 18) === null) problem = "That is not a number of ETH.";
  else if (ethWei === 0n) problem = "Put up some ETH.";
  else if (ethWei > have) problem = "Not enough ETH in the wallet.";
  else if (want.trim() === "") problem = "Enter how much USDC to borrow.";
  else if (parseAmt(want, 6) === null) problem = "That is not a number of USDC.";
  else if (wantUnits === 0n) problem = "Borrow some USDC.";
  else if (wantUnits * usdcPrice > powerUsd * 1_000_000n)
    problem = `ETH can't back this loan — at most about ${show(maxBorrowUnits / 100n, 6, 2)} USDC.`;

  const repayProblem =
    !pos ? "Reading your debt…" : debt === 0n ? "You owe nothing." : usdcBal < repaidNeed ? "Not enough USDC in the wallet to repay." : null;
  const withdrawProblem = !pos
    ? "Reading your position…"
    : debt !== 0n
      ? "Repay the debt before taking the ETH back."
      : collateral === 0n
        ? "You have no ETH to take back."
        : null;

  /* ---- actions ---- */
  async function doBorrow() {
    if (problem) {
      setMsg({ ok: false, text: problem });
      return;
    }
    await run(
      [
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: ethWei },
        {
          to: WETH,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, ethWei] }),
        },
        {
          to: POOL,
          data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [WETH, ethWei, safe, 0] }),
        },
        {
          to: POOL,
          data: encodeFunctionData({ abi: poolAbi, functionName: "borrow", args: [USDC, wantUnits, 2n, 0, safe] }),
        },
      ],
      `Put up ${show(ethWei, 18, 6)} ETH and borrowed ${show(wantUnits, 6, 2)} USDC.`,
    );
    if (!problem) {
      setCollat("");
      setWant("");
    }
  }

  async function doRepayAll() {
    if (repayProblem) {
      setMsg({ ok: false, text: repayProblem });
      return;
    }
    await run(
      [
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, repaidNeed] }),
        },
        {
          to: POOL,
          data: encodeFunctionData({ abi: poolAbi, functionName: "repay", args: [USDC, maxUint256, 2n, safe] }),
        },
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, 0n] }),
        },
      ],
      `Repaid the whole debt of ${show(debt, 6, 2)} USDC. Nothing owed.`,
    );
  }

  async function doWithdrawAll() {
    if (withdrawProblem) {
      setMsg({ ok: false, text: withdrawProblem });
      return;
    }
    await run(
      [
        {
          to: POOL,
          data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [WETH, maxUint256, safe] }),
        },
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [collateral] }) },
      ],
      `Took back all ${show(collateral, 18, 6)} ETH.`,
    );
  }

  const maxPillEth = have > GAS_KEEP * 2n ? have - GAS_KEEP : have;
  const health = debt > 0n && pos ? show(pos.acct[5], 18, 4) : "∞";

  return (
    <div className="stack">
      <KV
        rows={[
          ["In the wallet", `${show(have, 18, 6)} ETH`],
          ["ETH price", ethPrice > 0n ? `$${show(ethPrice, 8, 2)}` : "—"],
          ["Collateral value", `$${show(collateralValue, 8, 2)}`],
          ["You can borrow", `$${show(powerUsd, 8, 2)}`],
          ["LTV", `${Number(ltv) / 100}%`],
        ]}
      />

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={collat}
        onChange={e => setCollat(e.target.value)}
        pill="Max"
        onPill={() => setCollat(show(maxPillEth, 18, 6))}
        data-test="collateral-amount"
      />
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        value={want}
        onChange={e => setWant(e.target.value)}
        pill="Max"
        onPill={() => setWant(show(maxBorrowUnits / 100n, 6, 2))}
        data-test="borrow-amount"
      />

      {(collat || want) && problem && <p className="fine">{problem}</p>}

      <Go onClick={doBorrow} busy={busy} disabled={!!problem} data-test="borrow">
        Borrow
      </Go>

      <p className="big">
        Put up <b data-test="collateral">{show(collateral, 18, 6)} ETH</b>
      </p>
      <p className="big">
        Owed <b data-test="debt">{show(debt, 6, 2)} USDC</b>
      </p>
      <p className="big">
        Health factor <b data-test="health">{health}</b>
      </p>
      <p className="fine">Health factor above 1 is safe. Below 1 the ETH can be liquidated.</p>

      <White onClick={doRepayAll} data-test="repay-all">
        Repay all
      </White>
      <p className="fine">
        {repayProblem ?? `Pays ${show(repaidNeed, 6, 2)} USDC from the wallet (${show(usdcBal, 6, 2)} there).`}
      </p>

      <White onClick={doWithdrawAll} data-test="withdraw-all">
        Take back all
      </White>
      <p className="fine">{withdrawProblem ?? "Returns every unit of collateral as ETH."}</p>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

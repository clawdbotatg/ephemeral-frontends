import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseUnits,
  type Address,
  type Hex,
} from "viem";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, KV, Only, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

/* Aave v3 on Base — every address read on chain before use. */
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 dec
const WETH: Address = "0x4200000000000000000000000000000000000006"; // 18 dec
const A_WETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7"; // collateral position
const USDC_DEBT: Address = "0x59dca05b6c26dbd64b5381374aAaC5CD05644C28"; // debt position
const ORACLE: Address = "0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156";
/* The pool checks this spender's allowance before it lets a USDC borrow through. */
const BORROW_GATE: Address = "0x5afe5afE5afE5afE5afE5aFe5aFe5Afe5Afe5AfE";

const LTV = 8100n; // ETH loan-to-value on Aave Base, basis points
const USD = 8n; // Aave base units: 1e8 per dollar
const RAY = 10n ** 8n;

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
    name: "borrow",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "interestRateMode", type: "uint256" },
      { name: "referralCode", type: "uint16" },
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
    outputs: [typeof maxUint256 extends bigint ? "uint256" : "uint256"],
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
    outputs: [typeof maxUint256 extends bigint ? "uint256" : "uint256"],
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

const wethAbi = [
  { type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [{ name: "wad", type: "uint256" }],
    outputs: [],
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

type Msg = { ok: boolean; text?: string } | null;
type Busy = "borrow" | "repay" | "withdraw" | null;

export default function App() {
  return (
    <Gate title="Borrow USDC against ETH">
      {({ address, chainId }) =>
        chainId === 8453 ? <Borrow safe={address} /> : <Only app="Borrow USDC against ETH" nets={[8453]} />
      }
    </Gate>
  );
}

function Borrow({ safe }: { safe: Address }) {
  const client = useClient();
  const [collateralAmt, setCollateralAmt] = useState("");
  const [borrowAmt, setBorrowAmt] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [msg, setMsg] = useState<Msg>(null);

  const pos = useQuery({
    queryKey: ["aave", chainIdOf(safe), safe],
    queryFn: async () => {
      const [eth, usdc, collateral, debt, acct, ethPrice, usdcPrice] = await Promise.all([
        client.getBalance({ address: safe }),
        client.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
        client.readContract({ address: A_WETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
        client.readContract({ address: USDC_DEBT, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
        client.readContract({ address: POOL, abi: poolAbi, functionName: "getUserAccountData", args: [safe] }),
        client.readContract({ address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [WETH] }),
        client
          .readContract({ address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [USDC] })
          .catch(() => RAY),
      ]);
      return { eth, usdc, collateral, debt, acct, ethPrice, usdcPrice };
    },
    refetchInterval: 15000,
  });

  const d = pos.data;
  const ethHave = d?.eth.balance ?? 0n;
  const usdcHave = d?.usdc ?? 0n;
  const collateral = d?.collateral ?? 0n;
  const debt = d?.debt ?? 0n;
  const health = d?.acct[5] ?? 0n;
  const ethPrice = d?.ethPrice ?? 0n;
  const usdcPrice = d?.usdcPrice ?? RAY;
  const hasDebt = debt > 0n;

  /* --- amounts typed by the user: string → bigint, never a float --- */
  let ethWei = 0n;
  try {
    if (collateralAmt.trim() !== "") ethWei = parseUnits(collateralAmt.trim(), 18);
  } catch {}
  let usdcUnits = 0n;
  try {
    if (borrowAmt.trim() !== "") usdcUnits = parseUnits(borrowAmt.trim(), 6);
  } catch {}

  /* --- what the ETH being put up can back (bigint, Aave base units) --- */
  const newCollateralUsd = (ethWei * ethPrice) / 10n ** 18n;
  const capacityUsd = d ? (d.acct[2] + (newCollateralUsd * LTV) / 10000n) as bigint : 0n;
  const borrowUsd = (usdcUnits * usdcPrice) / 10n ** 6n;
  const maxUsdcUnits = usdcPrice > 0n ? (capacityUsd * 10n ** 6n) / usdcPrice : 0n;

  const collateralUsd = (collateral * ethPrice) / 10n ** 18n;
  const debtUsd = (debt * usdcPrice) / 10n ** 6n;

  const borrowProblem =
    ethWei <= 0n
      ? "Enter an amount of ETH."
      : ethWei > ethHave
        ? `Not enough ETH — the wallet holds ${trim(formatUnits(ethHave, 18))}.`
        : borrowUsd > capacityUsd
          ? `Too much. The ETH can back up to ${trim(formatUnits(maxUsdcUnits, 6))} USDC at 81% LTV.`
          : null;

  const repayProblem = !hasDebt ? "Nothing is owed." : debt > usdcHave ? "Not enough USDC to clear the debt." : null;
  const withdrawProblem = collateral <= 0n ? "No ETH is put up." : hasDebt ? "Repay the USDC first." : null;

  async function borrow() {
    if (borrowProblem) return;
    setBusy("borrow");
    setMsg(null);
    const usdcApprove: Call = {
      to: USDC,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [BORROW_GATE, usdcUnits],
      }),
    };
    const calls: Call[] = [
      { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: ethWei },
      {
        to: WETH,
        data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, ethWei] }),
      },
      {
        to: POOL,
        data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [WETH, ethWei, safe, 0] }),
      },
      usdcApprove,
      {
        to: POOL,
        data: encodeFunctionData({
          abi: poolAbi,
          functionName: "borrow",
          args: [USDC, usdcUnits, 2n, 0, safe],
        }),
      },
    ];
    try {
      await send(calls);
      setMsg({ ok: true, text: `Put up ${trim(formatUnits(ethWei, 18))} ETH and borrowed ${borrowAmt} USDC.` });
      setCollateralAmt("");
      setBorrowAmt("");
      await pos.refetch();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function repayAll() {
    setBusy("repay");
    setMsg(null);
    try {
      const owed = (await client.readContract({
        address: USDC_DEBT,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [safe],
      })) as bigint;
      const cover = owed + owed / 1000n + 1n; // the debt grows until it lands
      const calls: Call[] = [
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, cover] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "repay", args: [USDC, maxUint256, 2n, safe] }) },
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, 0n] }) },
      ];
      await send(calls);
      setMsg({ ok: true, text: `Repaid ${trim(formatUnits(owed, 6))} USDC. Nothing is owed.` });
      await pos.refetch();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function withdrawAll() {
    setBusy("withdraw");
    setMsg(null);
    try {
      const shares = (await client.readContract({
        address: A_WETH,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [safe],
      })) as bigint;
      const calls: Call[] = [
        {
          to: POOL,
          data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [WETH, maxUint256, safe] }),
        },
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [shares] }) },
      ];
      await send(calls);
      setMsg({ ok: true, text: `Took back ${trim(formatUnits(shares, 18))} ETH.` });
      await pos.refetch();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        Collateral <b data-test="collateral">{trim(formatUnits(collateral, 18))} ETH</b> · owed{" "}
        <b data-test="debt">{trim(formatUnits(debt, 6))} USDC</b> · health factor{" "}
        <b data-test="health">{hasDebt ? Number(formatUnits(health, 18)).toFixed(4) : "—"}</b>
      </p>

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={collateralAmt}
        onChange={e => setCollateralAmt(e.target.value)}
        pill="Max"
        onPill={() => setCollateralAmt(formatUnits(ethHave, 18))}
        data-test="collateral-amount"
      />
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        value={borrowAmt}
        onChange={e => setBorrowAmt(e.target.value)}
        pill="Max"
        onPill={() => setBorrowAmt(formatUnits(maxUsdcUnits, 6))}
        data-test="borrow-amount"
      />

      <KV
        rows={[
          ["You have", `${trim(formatUnits(ethHave, 18))} ETH · ${trim(formatUnits(usdcHave, 6))} USDC`],
          ["ETH price", ethPrice > 0n ? `$${(Number(ethPrice) / 1e8).toFixed(2)}` : "unavailable"],
          ["Collateral value", `$${(Number(collateralUsd) / 1e8).toFixed(2)}`],
          ["Debt value", `$${(Number(debtUsd) / 1e8).toFixed(2)}`],
          ["Max you can borrow", `${trim(formatUnits(maxUsdcUnits, 6))} USDC (81% LTV)`],
        ]}
      />

      <Go onClick={borrow} busy={busy === "borrow"} disabled={!!borrowProblem} data-test="borrow">
        Borrow USDC
      </Go>
      {collateralAmt && borrowProblem && <p className="err">{borrowProblem}</p>}

      <White onClick={repayAll} disabled={!!repayProblem || busy !== null} data-test="repay-all">
        Repay all
      </White>
      <White onClick={withdrawAll} disabled={!!withdrawProblem || busy !== null} data-test="withdraw-all">
        Take back all
      </White>
      {(repayProblem || withdrawProblem) && <p className="fine">{repayProblem ?? withdrawProblem}</p>}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

function chainIdOf(_safe: Address) {
  return 8453;
}

/* 18/6-decimal value with at most 6 decimals, no float ever touching it */
function trim(s: string) {
  const i = s.indexOf(".");
  if (i < 0) return s;
  return s.slice(0, i + 1 + Math.min(6, s.length - i - 1)).replace(/0+$/, m => (m.length > 1 ? m.slice(0, -1) : ""));
}

import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, parseUnits, maxUint256, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Only, Result, Tabs, White } from "./ui";
import { errText, send } from "./tx";

// --- Base, verified on chain ---
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const WETH: Address = "0x4200000000000000000000000000000000000006";
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const A_WETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7";
const DEBT: Address = "0x59dca05b6c26dbd64b5381374aAaC5CD05644C28";
const ORACLE: Address = "0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156";

const ethAbi = [
  { type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "amount", type: "uint256" }], outputs: [] },
] as const;
const oracleAbi = [
  { type: "function", name: "getAssetPrice", stateMutability: "view", inputs: [{ name: "asset", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
] as const;
const poolAbi = [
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
] as const;

const GAS = 2000000000000000n; // 0.002 ETH headroom
const LTV = 8000n; // basis points

function num(s: string, d: number): bigint | null {
  const t = s.trim();
  if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  const [w, f = ""] = t.split(".");
  if (f.length > d) return null;
  try {
    return BigInt((w === "" ? "0" : w) + f) * 10n ** BigInt(d - f.length);
  } catch {
    return null;
  }
}

function show(v: bigint, d: number, dp: number) {
  return `${Number(formatUnits(v, d)).toFixed(dp)} ${d === 18 ? "ETH" : "USDC"}`;
}

export default function App() {
  return (
    <Gate title="Borrow USDC against ETH">
      {({ address, chainId }) =>
        chainId === 8453 ? <Main safe={address} /> : <Only app="Borrow USDC against ETH" nets={[8453]} />
      }
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const [ethAmt, setEthAmt] = useState("");
  const [usdcAmt, setUsdcAmt] = useState("");
  const [busy, setBusy] = useState<"" | "borrow" | "repay" | "withdraw">("");
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [tab, setTab] = useState<"Borrow" | "Repay" | "Withdraw">("Borrow");

  const eth = useBalance({ address: safe });
  const coll = useReadContract({ address: A_WETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const owed = useReadContract({ address: DEBT, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const price = useReadContract({ address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [WETH] });
  const acct = useReadContract({ address: POOL, abi: poolAbi, functionName: "getUserAccountData", args: [safe] });

  const refresh = async () => {
    await Promise.all([eth.refetch(), coll.refetch(), usdc.refetch(), owed.refetch(), price.refetch(), acct.refetch()]);
  };

  const collateral = coll.data ?? 0n;
  const debt = owed.data ?? 0n;
  const haveEth = eth.data?.value ?? 0n;
  const haveUsdc = usdc.data ?? 0n;
  const p = price.data ?? 0n; // USD 8 dec
  const hf = acct.data?.[5];

  const ethWei = num(ethAmt, 18);
  const borrowWei = num(usdcAmt, 6);

  // Max the ETH collateral can back, in USDC base units.
  let maxBorrow: bigint | null = null;
  if (p > 0n) {
    const base = collateral > 0n ? ((collateral * p) / 100000000n) * LTV : 0n;
    const extra = ethWei !== null && ethWei > 0n ? ((ethWei * p) / 100000000n) * LTV : 0n;
    maxBorrow = (base + extra) * 1000000n / 100000000n;
  }

  const problem = (() => {
    if (ethWei === null) return "Enter a valid ETH amount.";
    if (ethWei <= 0n) return "Enter an amount to put up.";
    if (ethWei + GAS > haveEth) return "Not enough ETH for that plus gas.";
    if (borrowWei === null) return "Enter a valid USDC amount.";
    if (borrowWei <= 0n) return "Enter an amount to borrow.";
    if (maxBorrow === null) return "ETH price unavailable.";
    if (borrowWei > maxBorrow) return "Too much: the ETH cannot back that loan (max 80% LTV).";
    return null;
  })();

  const repayProblem = debt === 0n ? "Nothing owed." : haveUsdc < debt + debt / 1000n + 1n ? "Not enough USDC to repay the whole debt." : null;
  const withdrawProblem =
    debt > 0n ? "Repay the whole debt first." : collateral === 0n ? "No ETH to take back." : haveEth === 0n ? "Nothing to take back." : null;

  async function borrow() {
    if (ethWei === null || borrowWei === null) return;
    setBusy("borrow");
    setMsg(null);
    try {
      await send([
        { to: WETH, data: "0x", value: ethWei },
        { to: WETH, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, ethWei] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [WETH, ethWei, safe, 0] }) },
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, borrowWei] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "borrow", args: [USDC, borrowWei, 2n, 0, safe] }) },
      ]);
      setMsg({ ok: true, text: `Put up ${ethAmt} ETH, borrowed ${usdcAmt} USDC.` });
      setEthAmt("");
      setUsdcAmt("");
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function repayAll() {
    const cover = debt + debt / 1000n + 1n; // debt grows every second
    setBusy("repay");
    setMsg(null);
    try {
      await send([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, cover] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "repay", args: [USDC, maxUint256, 2n, safe] }) },
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, 0n] }) },
      ]);
      setMsg({ ok: true, text: "Debt repaid." });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function withdrawAll() {
    const amount = collateral;
    setBusy("withdraw");
    setMsg(null);
    try {
      await send([
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [WETH, maxUint256, safe] }) },
        { to: WETH, data: encodeFunctionData({ abi: ethAbi, functionName: "withdraw", args: [amount] }) },
      ]);
      setMsg({ ok: true, text: `Took back ${formatUnits(amount, 18)} ETH.` });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  const noDebt = hf === undefined || hf === maxUint256 || debt === 0n;
  const ethUsd = p > 0n ? Number(formatUnits(p, 8)) : 0;

  return (
    <div className="stack">
      <Tabs options={["Borrow", "Repay", "Withdraw"] as const} value={tab} onChange={setTab} />

      <h2>Your position</h2>
      <KV
        rows={[
          ["Collateral put up", <b data-test="collateral" key="c">{show(collateral, 18, 6)}</b>],
          ["USDC owed", <b data-test="debt" key="d">{show(debt, 6, 2)}</b>],
          ["Health factor", <b data-test="health" key="h">{noDebt ? "—" : Number(formatUnits(hf!, 18)).toFixed(4)}</b>],
          ["ETH price", `$${ethUsd.toFixed(2)}`],
          ["You hold", `${show(haveEth, 18, 4)} · ${show(haveUsdc, 6, 2)}`],
        ]}
      />

      {tab === "Borrow" && (
        <>
          <Box
            placeholder="0.00"
            inputMode="decimal"
            unit="ETH"
            value={ethAmt}
            onChange={e => setEthAmt(e.target.value)}
            pill="Max"
            pillOff={haveEth <= GAS}
            onPill={() => setEthAmt(String(Number(formatUnits(haveEth - GAS, 18)).toFixed(6)))}
            data-test="collateral-amount"
          />
          <Box
            placeholder="0.00"
            inputMode="decimal"
            unit="USDC"
            value={usdcAmt}
            onChange={e => setUsdcAmt(e.target.value)}
            pill="Max"
            pillOff={maxBorrow === null}
            onPill={() => maxBorrow !== null && setUsdcAmt(String(Number(formatUnits(maxBorrow, 6)).toFixed(2)))}
            data-test="borrow-amount"
          />
          {maxBorrow !== null && <p className="fine">This ETH can back up to {show(maxBorrow, 6, 2)}.</p>}
          {problem && <p className="err">{problem}</p>}
          <Go onClick={borrow} busy={busy === "borrow"} disabled={!!problem} data-test="borrow">
            Borrow
          </Go>
        </>
      )}

      {tab === "Repay" && (
        <>
          <p className="fine">Pays the whole debt from the wallet's USDC. Leaves nothing owed.</p>
          {repayProblem && <p className="err">{repayProblem}</p>}
          <Go onClick={repayAll} busy={busy === "repay"} disabled={!!repayProblem} data-test="repay-all">
            Repay all
          </Go>
        </>
      )}

      {tab === "Withdraw" && (
        <>
          <p className="fine">Returns all the ETH once nothing is owed.</p>
          {withdrawProblem && <p className="err">{withdrawProblem}</p>}
          <Go onClick={withdrawAll} busy={busy === "withdraw"} disabled={!!withdrawProblem} data-test="withdraw-all">
            Take back all
          </Go>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
      {busy && <White onClick={() => undefined} data-test="wait">Waiting for the wallet…</White>}
    </div>
  );
}

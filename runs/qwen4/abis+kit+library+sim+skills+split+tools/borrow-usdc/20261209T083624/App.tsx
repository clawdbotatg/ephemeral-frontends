import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, maxUint256, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Only, Result } from "./ui";
import { errText, send } from "./tx";

// --- Base, verified on chain ---
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const WETH: Address = "0x4200000000000000000000000000000000000006";
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const A_WETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7";
const DEBT: Address = "0x59dca05b6c26dbd64b5381374aAaC5CD05644C28";
const ORACLE: Address = "0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156";

const ethAbi = [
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

const GAS = 2000000000000000n; // 0.002 ETH headroom for gas
const LTV_BPS = 8000n; // 80%
const RAY = 10n ** 8n; // price is USD, 8 decimals

// String -> bigint in the token's real units. No floats anywhere.
function parseAmount(s: string, decimals: number): bigint | null {
  const t = s.trim();
  if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  const [whole, frac = ""] = t.split(".");
  if (frac.length > decimals) return null;
  return BigInt((whole === "" ? "0" : whole) + frac) * 10n ** BigInt(decimals - frac.length);
}

function token(value: bigint, decimals: number, dp: number, unit: string) {
  return `${Number(formatUnits(value, decimals)).toFixed(dp)} ${unit}`;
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

  const eth = useBalance({ address: safe });
  const coll = useReadContract({ address: A_WETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const owed = useReadContract({ address: DEBT, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const price = useReadContract({ address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [WETH] });
  const acct = useReadContract({ address: POOL, abi: poolAbi, functionName: "getUserAccountData", args: [safe] });

  const refresh = async () => {
    await Promise.all([eth.refetch(), coll.refetch(), usdc.refetch(), owed.refetch(), price.refetch(), acct.refetch()]);
  };

  const collateral = coll.data ?? 0n; // aWETH balanceOf is WETH wei
  const debt = owed.data ?? 0n;
  const haveEth = eth.data?.value ?? 0n;
  const haveUsdc = usdc.data ?? 0n;
  const p = price.data ?? 0n; // USD, 8 decimals
  const hf = acct.data?.[5];

  const ethWei = parseAmount(ethAmt, 18);
  const borrowWei = parseAmount(usdcAmt, 6);

  // How much USDC the ETH on the table can back, in USDC base units (6 dec).
  let maxBorrow: bigint | null = null;
  if (acct.data && p > 0n) {
    const available8 = acct.data[2] ?? 0n; // already net of existing debt, USD 8 dec
    const fresh8 = ethWei && ethWei > 0n ? ((ethWei * p) / 10n ** 18n) * LTV_BPS / 10000n : 0n;
    maxBorrow = ((available8 + fresh8) * 10n ** 6n) / 10n ** 8n;
  }

  const problem = (() => {
    if (ethWei === null) return "Enter a valid ETH amount.";
    if (ethWei <= 0n) return "Enter an amount to put up.";
    if (ethWei + GAS > haveEth) return "Not enough ETH for that plus gas.";
    if (borrowWei === null) return "Enter a valid USDC amount.";
    if (borrowWei <= 0n) return "Enter an amount to borrow.";
    if (maxBorrow === null) return "ETH price unavailable.";
    if (borrowWei > maxBorrow)
      return `Too much: the ETH cannot back that loan. The most is ${token(maxBorrow, 6, 2, "USDC")}.`;
    return null;
  })();
  const shownProblem = ethAmt !== "" || usdcAmt !== "" ? problem : null;

  const repayCover = debt + debt / 1000n + 1n; // the debt grows every second
  const repayProblem =
    debt === 0n ? "Nothing owed." : haveUsdc < repayCover ? `Not enough USDC — the whole debt is ${token(debt, 6, 2, "USDC")}.` : null;

  const withdrawProblem =
    debt > 0n ? "Repay the whole debt first." : collateral === 0n ? "No ETH to take back." : null;

  async function borrow() {
    if (ethWei === null || borrowWei === null) return;
    const put = ethWei;
    const get = borrowWei;
    setBusy("borrow");
    setMsg(null);
    try {
      await send([
        { to: WETH, data: "0x", value: put },
        { to: WETH, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, put] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [WETH, put, safe, 0] }) },
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, get] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "borrow", args: [USDC, get, 2n, 0, safe] }) },
      ]);
      setMsg({ ok: true, text: `Put up ${ethAmt} ETH and borrowed ${usdcAmt} USDC.` });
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
    setBusy("repay");
    setMsg(null);
    try {
      await send([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, repayCover] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "repay", args: [USDC, maxUint256, 2n, safe] }) },
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, 0n] }) },
      ]);
      setMsg({ ok: true, text: "Debt repaid in full." });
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
      <h2>Your position</h2>
      <KV
        rows={[
          ["Collateral put up", <b data-test="collateral" key="c">{token(collateral, 18, 6, "ETH")}</b>],
          ["USDC owed", <b data-test="debt" key="d">{token(debt, 6, 4, "USDC")}</b>],
          ["Health factor", <b data-test="health" key="h">{noDebt ? "—" : Number(formatUnits(hf!, 18)).toFixed(4)}</b>],
          ["ETH price", `$${ethUsd.toFixed(2)}`],
          ["You hold", <span key="y">{token(haveEth, 18, 4, "ETH")} · {token(haveUsdc, 6, 2, "USDC")}</span>],
        ]}
      />

      <h2>Borrow</h2>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={ethAmt}
        onChange={e => setEthAmt(e.target.value)}
        pill="Max"
        pillOff={haveEth <= GAS}
        onPill={() => setEthAmt(Number(formatUnits(haveEth - GAS, 18)).toFixed(6))}
        data-test="collateral-amount"
      />
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        value={usdcAmt}
        onChange={e => setUsdcAmt(e.target.value)}
        pill="Max"
        pillOff={maxBorrow === null || maxBorrow === 0n}
        onPill={() => maxBorrow !== null && setUsdcAmt(Number(formatUnits(maxBorrow, 6)).toFixed(2))}
        data-test="borrow-amount"
      />
      {ethWei !== null && ethWei > 0n && maxBorrow !== null && (
        <p className="fine">This ETH can back up to {token(maxBorrow, 6, 2, "USDC")}.</p>
      )}
      {shownProblem && <p className="err">{shownProblem}</p>}
      <Go onClick={borrow} busy={busy === "borrow"} disabled={!!problem} data-test="borrow">
        Borrow
      </Go>

      <h2>Repay</h2>
      <p className="fine">Pays the whole debt from the wallet's USDC and leaves nothing owed.</p>
      {debt > 0n && <p className="fine">Whole debt right now: {token(debt, 6, 4, "USDC")}</p>}
      {debt > 0n && repayProblem && <p className="err">{repayProblem}</p>}
      <Go onClick={repayAll} busy={busy === "repay"} disabled={!!repayProblem} data-test="repay-all">
        Repay all
      </Go>

      <h2>Withdraw</h2>
      <p className="fine">Returns all the ETH once nothing is owed.</p>
      {collateral > 0n && <p className="fine">In the pool: {token(collateral, 18, 6, "ETH")}</p>}
      {collateral > 0n && withdrawProblem && <p className="err">{withdrawProblem}</p>}
      <Go onClick={withdrawAll} busy={busy === "withdraw"} disabled={!!withdrawProblem} data-test="withdraw-all">
        Take back all
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

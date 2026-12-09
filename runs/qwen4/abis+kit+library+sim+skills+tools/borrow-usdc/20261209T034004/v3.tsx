import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseUnits,
  type Abi,
  type Address,
} from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Net, Only, Result, White } from "./ui";
import { errText, send, type Call } from "./tx";

// Base mainnet
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool
const WETH: Address = "0x4200000000000000000000000000000000000006";
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const AWETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7"; // ETH put up; balanceOf in ETH
const VDEBT: Address = "0x59dca05b6c26dbd64b5381374aAaC5CD05644C28"; // variable debt USDC; balanceOf = USDC owed
const ORACLE: Address = "0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156"; // getAssetPrice -> USD, 8 decimals
const LTV_BPS = 8000n; // ETH lends up to 80% of its dollar value

// A plain `Abi` keeps encodeFunctionData generic-friendly (its inferred literal
// tuple form can make the args parameter resolve to the wrong type).
const poolAbi = [
  { type: "function", name: "supply", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "onBehalfOf", type: "address" }, { name: "referralCode", type: "uint16" }], outputs: [] },
  { type: "function", name: "borrow", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "interestRateMode", type: "uint256" }, { name: "referralCode", type: "uint16" }, { name: "onBehalfOf", type: "address" }], outputs: [] },
  { type: "function", name: "repay", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "interestRateMode", type: "uint256" }, { name: "onBehalfOf", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "to", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "getUserAccountData", stateMutability: "view", inputs: [{ name: "user", type: "address" }], outputs: [{ name: "totalCollateralBase", type: "uint256" }, { name: "totalDebtBase", type: "uint256" }, { name: "availableBorrowsBase", type: "uint256" }, { name: "currentLiquidationThreshold", type: "uint256" }, { name: "ltv", type: "uint256" }, { name: "healthFactor", type: "uint256" }] },
] satisfies Abi as Abi;

const wethAbi = [
  { type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "wamount", type: "uint256" }], outputs: [] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "src", type: "address" }, { name: "guy", type: "address" }], outputs: [{ type: "bool" }] },
] satisfies Abi as Abi;

const oracleAbi = [
  { type: "function", name: "getAssetPrice", stateMutability: "view", inputs: [{ name: "asset", type: "address" }], outputs: [{ type: "uint256" }] },
] satisfies Abi as Abi;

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
  // --- reads -------------------------------------------------------------
  const ethBal = useBalance({ address: safe });
  const usdcBal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const collat = useReadContract({ address: AWETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] }); // ETH put up
  const debt = useReadContract({ address: VDEBT, abi: erc20Abi, functionName: "balanceOf", args: [safe] });   // USDC owed
  const account = useReadContract({ address: POOL, abi: poolAbi, functionName: "getUserAccountData", args: [safe] });
  const ethPrice = useReadContract({ address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [WETH] });
  const usdcPrice = useReadContract({ address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [USDC] });

  const refetchAll = () => {
    ethBal.refetch();
    usdcBal.refetch();
    collat.refetch();
    debt.refetch();
    account.refetch();
    ethPrice.refetch();
    usdcPrice.refetch();
  };

  // --- numbers -----------------------------------------------------------
  const ethHave = ethBal.data?.value ?? 0n;
  const usdcHave = usdcBal.data ?? 0n;
  const collatEth = collat.data ?? 0n;      // wei of ETH as collateral
  const owed = debt.data ?? 0n;             // USDC owed, 6 decimals
  const healthRaw = account.data ? account.data[5] : 0n; // 18 decimals
  const pEth = ethPrice.data ?? 0n;         // USD, 8 decimals
  const pUsdc = usdcPrice.data ?? 0n;       // USD, 8 decimals

  // --- input state -------------------------------------------------------
  const [collAmt, setCollAmt] = useState("");
  const [borrowAmt, setBorrowAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let ethWei = 0n;
  try { ethWei = parseUnits(collAmt || "0", 18); } catch {}
  let usdcWei = 0n;
  try { usdcWei = parseUnits(borrowAmt || "0", 6); } catch {}

  // most USDC still lendable (6 decimals), from the existing position plus the new ETH
  let maxBorrow6 = 0n;
  if (pUsdc > 0n) {
    const collatUsd8 = (collatEth * pEth) / 10n ** 18n;
    const newUsd8 = (ethWei * pEth) / 10n ** 18n;
    const debtUsd8 = (owed * pUsdc) / 10n ** 6n;
    const headroom = ((collatUsd8 + newUsd8) * LTV_BPS) / 10000n - debtUsd8;
    maxBorrow6 = headroom > 0n ? (headroom * 10n ** 8n) / pUsdc : 0n;
  }

  let problem: string | null = null;
  if (!collAmt.trim()) problem = "Enter the ETH to put up.";
  else if (ethWei <= 0n) problem = "Enter an amount.";
  else if (ethWei > ethHave) problem = "Not enough ETH in the wallet.";
  else if (!borrowAmt.trim()) problem = "Enter the USDC to borrow.";
  else if (usdcWei <= 0n) problem = "Enter an amount.";
  else if (maxBorrow6 < 0n || usdcWei > maxBorrow6) problem = "The ETH can't back that loan. Borrow less.";

  // --- actions -----------------------------------------------------------
  async function borrow() {
    setBusy(true);
    setMsg(null);
    try {
      const calls: Call[] = [
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: ethWei },
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "approve", args: [POOL, ethWei] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [WETH, ethWei, safe, 0] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "borrow", args: [USDC, usdcWei, 2n, 0, safe] }) },
      ];
      await send(calls);
      setMsg({ ok: true, text: `Put up ${collAmt} ETH and borrowed ${borrowAmt} USDC.` });
      setCollAmt("");
      setBorrowAmt("");
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function repayAll() {
    setBusy(true);
    setMsg(null);
    try {
      const fresh = await debt.refetch();
      const freshOwed = fresh.data ?? 0n;
      if (freshOwed <= 0n) {
        setMsg({ ok: false, text: "Nothing is owed." });
        return;
      }
      if (freshOwed > usdcHave) {
        setMsg({ ok: false, text: `Not enough USDC: the debt is ${formatUnits(freshOwed, 6)} USDC.` });
        return;
      }
      // the debt grows until it lands, so approve a little extra
      const allowance = freshOwed + freshOwed / 1000n + 1n;
      const calls: Call[] = [
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, allowance] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "repay", args: [USDC, maxUint256, 2n, safe] }) },
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, 0n] }) },
      ];
      await send(calls);
      setMsg({ ok: true, text: "Repaid the whole debt." });
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdrawAll() {
    setBusy(true);
    setMsg(null);
    try {
      if (collatEth <= 0n) {
        setMsg({ ok: false, text: "No ETH is put up." });
        return;
      }
      const fresh = await collat.refetch();
      const w = fresh.data ?? 0n;
      const calls: Call[] = [
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [WETH, maxUint256, safe] }) },
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [w] }) },
      ];
      await send(calls);
      setMsg({ ok: true, text: `Took back ${formatUnits(w, 6)} ETH.` });
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  // --- render ------------------------------------------------------------
  return (
    <div className="stack">
      <Net chainId={8453} />
      <p className="fine">
        ETH balance <b data-test="eth-balance">{formatUnits(ethHave, 6)} ETH</b>
        {" · "}USDC balance <b data-test="usdc-balance">{formatUnits(usdcHave, 6)} USDC</b>
        {pEth > 0n && <>{" · "}1 ETH ≈ <b data-test="eth-price">${(Number(pEth) / 1e8).toFixed(2)}</b></>}
      </p>

      <h2>Your loan</h2>
      <KV
        rows={[
          ["Collateral (put up)", <b key="c" data-test="collateral">{formatUnits(collatEth, 6)} ETH</b>],
          ["Debt (owed)", <b key="d" data-test="debt">{formatUnits(owed, 6)} USDC</b>],
          ["Health factor (over 1 is safe)", <b key="h" data-test="health">{owed <= 0n ? "—" : (Number(healthRaw) / 1e18).toFixed(4)}</b>],
          ["Most you can still borrow", <b key="m">{formatUnits(maxBorrow6 > 0n ? maxBorrow6 : 0n, 6)} USDC</b>],
        ]}
      />

      <h2>Borrow</h2>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={collAmt}
        onChange={e => setCollAmt(e.target.value)}
        data-test="collateral-amount"
      />
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        value={borrowAmt}
        onChange={e => setBorrowAmt(e.target.value)}
        pill="Max"
        onPill={() => setBorrowAmt(formatUnits(maxBorrow6 > 0n ? maxBorrow6 : 0n, 6))}
        data-test="borrow-amount"
      />
      {(collAmt || borrowAmt) && problem && <p className="fine">{problem}</p>}
      <Go onClick={borrow} busy={busy} disabled={!!problem} data-test="borrow">
        Borrow USDC
      </Go>

      <h2>Manage</h2>
      <White onClick={repayAll} disabled={busy || owed <= 0n} data-test="repay-all">
        Repay all
      </White>
      <p className="fine">
        Pays the whole debt ({formatUnits(owed, 6)} USDC) from the wallet's USDC, then clears the approval.
      </p>
      <White onClick={withdrawAll} disabled={busy || collatEth <= 0n || owed > 0n} data-test="withdraw-all">
        Take back all
      </White>
      <p className="fine">Returns all {formatUnits(collatEth, 6)} ETH, once nothing is owed.</p>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

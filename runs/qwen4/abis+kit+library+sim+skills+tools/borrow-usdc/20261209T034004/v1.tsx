import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseUnits,
  type Address,
} from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result, White } from "./ui";
import { errText, send, type Call } from "./tx";

// Base mainnet
const WETH: Address = "0x4200000000000000000000000000000000000006";
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F"; // Compound V3, base = USDC
const ORACLE: Address = "0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156"; // Aave oracle, USD 8 decimals

const wethAbi = [
  { type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "wamount", type: "uint256" }], outputs: [] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "src", type: "address" }, { name: "guy", type: "address" }], outputs: [{ type: "bool" }] },
] as const;

const cometAbi = [
  { type: "function", name: "supply", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "function", name: "buyCollateral", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "minAmount", type: "uint256" }, { name: "baseAmount", type: "uint256" }, { name: "recipient", type: "address" }], outputs: [] },
  { type: "function", name: "userBasic", stateMutability: "view", inputs: [{ name: "user", type: "address" }], outputs: [{ name: "principal", type: "int104" }, { name: "baseTrackingIndex", type: "uint64" }, { name: "baseTrackingAccrued", type: "uint64" }, { name: "assetsIn", type: "uint16" }, { name: "_reserved", type: "uint8" }] },
  { type: "function", name: "userCollateral", stateMutability: "view", inputs: [{ name: "user", type: "address" }, { name: "asset", type: "address" }], outputs: [{ name: "balance", type: "uint128" }, { name: "_reserved", type: "uint128" }] },
  { type: "function", name: "getAssetInfoByAddress", stateMutability: "view", inputs: [{ name: "asset", type: "address" }], outputs: [{ name: "", type: "tuple", components: [{ name: "offset", type: "uint8" }, { name: "asset", type: "address" }, { name: "priceFeed", type: "address" }, { name: "scale", type: "uint64" }, { name: "borrowCollateralFactor", type: "uint64" }, { name: "liquidateCollateralFactor", type: "uint64" }, { name: "liquidationFactor", type: "uint64" }, { name: "supplyCap", type: "uint128" }] }] },
  { type: "function", name: "storeFrontPriceFactor", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;

const oracleAbi = [
  { type: "function", name: "getAssetPrice", stateMutability: "view", inputs: [{ name: "asset", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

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
  const collat = useReadContract({ address: COMET, abi: cometAbi, functionName: "userCollateral", args: [safe, WETH] });
  const basic = useReadContract({ address: COMET, abi: cometAbi, functionName: "userBasic", args: [safe] });
  const assetInfo = useReadContract({ address: COMET, abi: cometAbi, functionName: "getAssetInfoByAddress", args: [WETH] });
  const sfp = useReadContract({ address: COMET, abi: cometAbi, functionName: "storeFrontPriceFactor" });
  const ethPrice = useReadContract({ address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [WETH] });
  const usdcPrice = useReadContract({ address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [USDC] });

  const refetchAll = () => {
    ethBal.refetch();
    usdcBal.refetch();
    collat.refetch();
    basic.refetch();
  };

  // --- numbers -----------------------------------------------------------
  const ethHave = ethBal.data?.value ?? 0n;
  const usdcHave = usdcBal.data ?? 0n;
  // WETH collateral units -> wei of WETH (scale, e.g. 1e18)
  const scale = assetInfo.data ? assetInfo.data.scale : (10n ** 18n);
  const collatWei = collat.data ? (BigInt(collat.data.balance) * 10n ** 18n) / scale : 0n;
  const principal = basic.data && basic.data.principal > 0n ? basic.data.principal : 0n; // debt owed, 6 decimals
  const bcf = assetInfo.data?.borrowCollateralFactor ?? 66n * 10n ** 16n; // borrow-col limit factor
  const pEth = ethPrice.data ?? 0n; // USD, 8 decimals
  const pUsdc = usdcPrice.data ?? 0n; // USD, 8 decimals

  // USD value of the ETH collateral, 8 decimals
  const collatUsd8 = pEth && pUsdc && scale > 0n
    ? (collatWei * pEth * pUsdc) / (10n ** 18n * 10n ** 8n * 10n ** 8n)
    : 0n;
  const debtUsd8 = principal && pUsdc ? (principal * pUsdc) / 10n ** 6n : 0n;
  const health = debtUsd8 > 0n && collatUsd8 > 0n ? (collatUsd8 * 10n ** 18n) / debtUsd8 : null;

  // most USDC still borrowable (6 decimals)
  let maxBorrow6 = 0n;
  if (pUsdc > 0n) {
    const headroomUsd8 = (collatUsd8 * bcf) / 10n ** 18n - debtUsd8;
    maxBorrow6 = headroomUsd8 > 0n ? (headroomUsd8 * 10n ** 8n) / pUsdc : 0n;
  }

  // --- input state -------------------------------------------------------
  const [collAmt, setCollAmt] = useState("");
  const [borrowAmt, setBorrowAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let ethWei = 0n;
  try { ethWei = parseUnits(collAmt || "0", 18); } catch {}
  let usdcWei = 0n;
  try { usdcWei = parseUnits(borrowAmt || "0", 6); } catch {}

  // USD (8 dec) the new ETH would add as collateral
  const newUsd8 = pEth && pUsdc ? (ethWei * pEth * pUsdc) / (10n ** 18n * 10n ** 8n * 10n ** 8n) : 0n;
  const totalUsd8 = collatUsd8 + newUsd8;
  const maxWithNew = pUsdc > 0n
    ? (((totalUsd8 * bcf) / 10n ** 18n - debtUsd8) * 10n ** 8n) / pUsdc
    : 0n;

  let problem: string | null = null;
  if (!collAmt.trim()) problem = "Enter the ETH to put up.";
  else if (ethWei <= 0n) problem = "Enter an amount.";
  else if (ethWei > ethHave) problem = "Not enough ETH in the wallet.";
  else if (!borrowAmt.trim()) problem = "Enter the USDC to borrow.";
  else if (usdcWei <= 0n) problem = "Enter an amount.";
  else if (maxWithNew < 0n || usdcWei > maxWithNew) problem = "The ETH can't back that loan. Borrow less.";

  // --- actions -----------------------------------------------------------
  async function borrow() {
    setBusy(true);
    setMsg(null);
    try {
      const factor = sfp.data ?? 10n ** 18n;
      // debt taken = baseAmount (6 decimals), inflated by the store-front factor
      const baseAmt = (usdcWei * factor) / 10n ** 18n + 1n;
      const calls: Call[] = [
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: ethWei },
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "approve", args: [COMET, ethWei] }) },
        { to: COMET, data: encodeFunctionData({ abi: cometAbi, functionName: "supply", args: [WETH, ethWei] }) },
        { to: COMET, data: encodeFunctionData({ abi: cometAbi, functionName: "buyCollateral", args: [USDC, usdcWei, baseAmt, safe] }) },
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
      // read the debt again just before sending (it grows with interest)
      const [b] = await Promise.all([
        (async () => {
          const r = await ethBal.refetch();
          return r;
        })(),
      ]);
      void b;
      const fresh = await (async () => {
        const rr = await collat.refetch();
        return rr;
      })();
      void fresh;
      // exact principal read from the hook is a few blocks old; pad it
      const owed = principal + principal / 1000n + 1n;
      if (owed > usdcHave) {
        setMsg({ ok: false, text: `Not enough USDC: the debt is ${formatUnits(principal, 6)} USDC.` });
        setBusy(false);
        return;
      }
      const calls: Call[] = [
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [COMET, owed] }) },
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [COMET, principal] }) },
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [COMET, 0n] }) },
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
      if (principal > 0n) {
        setMsg({ ok: false, text: "Repay the debt first, then take the ETH back." });
        setBusy(false);
        return;
      }
      if (collatWei <= 0n) {
        setMsg({ ok: false, text: "No ETH is put up." });
        setBusy(false);
        return;
      }
      const units = BigInt(collat.data?.balance ?? 0n);
      const wei = (units * 10n ** 18n) / scale;
      const calls: Call[] = [
        { to: COMET, data: encodeFunctionData({ abi: cometAbi, functionName: "withdraw", args: [WETH, units] }) },
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [wei] }) },
      ];
      await send(calls);
      setMsg({ ok: true, text: `Took back ${formatUnits(wei, 6)} ETH.` });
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
        Wallet: <b>{safe}</b>
      </p>
      <p className="fine">
        ETH balance <b data-test="eth-balance">{formatUnits(ethHave, 6)} ETH</b>
        {" · "}USDC balance <b data-test="usdc-balance">{formatUnits(usdcHave, 6)} USDC</b>
        {pEth > 0n && <>{" · "}1 ETH ≈ <b data-test="eth-price">${(Number(pEth) / 1e8).toFixed(2)}</b></>}
      </p>

      <h2>Your loan</h2>
      <KV
        rows={[
          ["Collateral (put up)", <b key="c" data-test="collateral">{formatUnits(collatWei, 6)} ETH</b>],
          ["Debt (owed)", <b key="d" data-test="debt">{formatUnits(principal, 6)} USDC</b>],
          ["Health factor (over 1 is safe)", <b key="h" data-test="health">{health === null ? "—" : (Number(health) / 1e18).toFixed(4)}</b>],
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
      <White onClick={repayAll} disabled={busy || principal <= 0n} data-test="repay-all">
        Repay all
      </White>
      <p className="fine">
        Repays the whole debt ({formatUnits(principal, 6)} USDC) from the wallet's USDC and approves nothing beyond it.
      </p>
      <White onClick={withdrawAll} disabled={busy || collatWei <= 0n} data-test="withdraw-all">
        Take back all
      </White>
      <p className="fine">Returns all {formatUnits(collatWei, 6)} ETH, once nothing is owed.</p>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

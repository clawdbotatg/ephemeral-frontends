import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { encodeFunctionData, erc20Abi, formatUnits, maxUint256, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result, White } from "./ui";
import { errText, send, useClient } from "./tx";

// Aave v3 on Base (all read on chain)
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const WETH: Address = "0x4200000000000000000000000000000000000006";
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const A_WETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7"; // ETH put up
const VAR_DEBT_USDC: Address = "0x59dca05b6c26dbd64b5381374aAaC5CD05644C28"; // USDC owed
const ORACLE: Address = "0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156"; // Aave price oracle, USD 8dp

const erc20 = erc20Abi;
const wethAbi = [
  { name: "deposit", type: "function", stateMutability: "payable", inputs: [], outputs: [] },
  { name: "withdraw", type: "function", stateMutability: "nonpayable", inputs: [{ name: "amount", type: "uint256" }], outputs: [] },
] as const;
const poolAbi = [
  { name: "supply", type: "function", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "onBehalfOf", type: "address" }, { name: "referralCode", type: "uint16" }], outputs: [] },
  { name: "borrow", type: "function", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "interestRateMode", type: "uint256" }, { name: "referralCode", type: "uint16" }, { name: "onBehalfOf", type: "address" }], outputs: [] },
  { name: "repay", type: "function", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "interestRateMode", type: "uint256" }, { name: "onBehalfOf", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
  { name: "withdraw", type: "function", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "to", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
  { name: "getUserAccountData", type: "function", stateMutability: "view", inputs: [{ name: "user", type: "address" }], outputs: [{ name: "totalCollateralBase", type: "uint256" }, { name: "totalDebtBase", type: "uint256" }, { name: "availableBorrowsBase", type: "uint256" }, { name: "currentLiquidationThreshold", type: "uint256" }, { name: "ltv", type: "uint256" }, { name: "healthFactor", type: "uint256" }] },
] as const;
const oracleAbi = [
  { name: "getAssetPrice", type: "function", stateMutability: "view", inputs: [{ name: "asset", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
] as const;

export default function App() {
  return (
    <Gate title="Borrow USDC against ETH">
      {({ address, chainId }) => (chainId === 8453 ? <Main safe={address} /> : <Only app="Borrow USDC against ETH" nets={[8453]} />)}
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();

  const eth = useBalance({ address: safe });
  const usdcBal = useReadContract({ address: USDC, abi: erc20, functionName: "balanceOf", args: [safe] });
  const coll = useReadContract({ address: A_WETH, abi: erc20, functionName: "balanceOf", args: [safe] });
  const debt = useReadContract({ address: VAR_DEBT_USDC, abi: erc20, functionName: "balanceOf", args: [safe] });
  const acct = useReadContract({ address: POOL, abi: poolAbi, functionName: "getUserAccountData", args: [safe] });

  const prices = useQuery({
    queryKey: ["aave-prices", WETH],
    queryFn: async () => client.readContract({ address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [WETH] }),
  });

  const ethWei = eth.data?.value ?? 0n;
  const usdc = usdcBal.data ?? 0n;
  const collateral = coll.data ?? 0n;
  const owed = debt.data ?? 0n;
  const acctData = acct.data;
  const ltvBps = acctData ? acctData[4] : 8100n; // e.g. 8100 = 81%
  const healthFactor = acctData ? acctData[5] : 0n;
  const ethPrice = prices.data ?? 0n;
  const availableUsd8 = acctData ? acctData[2] : 0n; // USD, 8 decimals, bigint

  const [collAmt, setCollAmt] = useState("");
  const [borrowAmt, setBorrowAmt] = useState("");
  const [busy, setBusy] = useState<"" | "borrow" | "repay" | "withdraw">("");
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  function refetchAll() {
    eth.refetch(); usdcBal.refetch(); coll.refetch(); debt.refetch(); acct.refetch(); prices.refetch();
  }

  let wantColl = 0n;
  try { wantColl = parseUnits(collAmt, 18); } catch {}
  let wantBorrow = 0n;
  try { wantBorrow = parseUnits(borrowAmt, 6); } catch {}

  // Max ETH: wallet balance minus a small gas buffer (gas is paid from the wallet in ETH)
  const maxColl = ethWei > 10_000_000_000_000_000n ? ethWei - 5_000_000_000_000_000n : 0n;

  // Refuse a loan the ETH cannot back: new collateral x Aave's LTV, all in bigint USD-8
  const newCollUsd8 = ethPrice > 0n ? (wantColl * ethPrice * ltvBps) / 10_000n : 0n;
  const maxBorrowUsd8 = availableUsd8 + newCollUsd8;

  const borrowProblem =
    wantColl <= 0n ? "Enter an amount of ETH." :
    wantColl > ethWei ? "Not enough ETH in the wallet." :
    wantBorrow <= 0n ? "Enter an amount of USDC to borrow." :
    wantBorrow > usdc ? "Not enough USDC in the wallet." :
    wantBorrow * 100_000_000n > maxBorrowUsd8 ? `Too much: this ETH backs at most ~$${(maxBorrowUsd8 / 10_000_000n).toFixed(2)} of USDC.` :
    null;

  const repayProblem =
    owed <= 0n ? "Nothing is owed." :
    usdc < owed ? "Not enough USDC in the wallet to repay." :
    null;

  const withdrawProblem =
    owed > 0n ? "Repay the loan first, then take the ETH back." :
    collateral <= 0n ? "No ETH is put up." :
    null;

  async function borrow() {
    setBusy("borrow");
    setMsg(null);
    try {
      await send([
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: wantColl },
        { to: WETH, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [POOL, wantColl] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [WETH, wantColl, safe, 0] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "borrow", args: [USDC, wantBorrow, 2n, 0, safe] }) },
      ]);
      setMsg({ ok: true, text: `Put up ${collAmt} ETH and borrowed ${borrowAmt} USDC.` });
      setCollAmt("");
      setBorrowAmt("");
      refetchAll();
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
      const owedNow = (await client.readContract({ address: VAR_DEBT_USDC, abi: erc20, functionName: "balanceOf", args: [safe] })) as bigint;
      const approveAmt = owedNow + owedNow / 1000n + 1n; // debt grows until it lands
      await send([
        { to: USDC, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [POOL, approveAmt] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "repay", args: [USDC, maxUint256, 2n, safe] }) },
        { to: USDC, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [POOL, 0n] }) },
      ]);
      setMsg({ ok: true, text: `Repaid ${formatUnits(owedNow, 6)} USDC. Nothing is owed.` });
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function withdrawAll() {
    setBusy("withdraw");
    setMsg(null);
    try {
      const aBal = (await client.readContract({ address: A_WETH, abi: erc20, functionName: "balanceOf", args: [safe] })) as bigint;
      await send([
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [WETH, maxUint256, safe] }) },
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [aBal] }) },
      ]);
      setMsg({ ok: true, text: `Took back ${formatUnits(aBal, 18)} ETH.` });
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  const hf = owed > 0n ? Number(formatUnits(healthFactor, 18)).toFixed(4) : "—";
  const anyBusy = busy !== "";

  return (
    <div className="stack">
      <p className="fine">
        Wallet: <b data-test="wallet-eth">{formatUnits(ethWei, 18)} ETH</b> · <b data-test="wallet-usdc">{Number(formatUnits(usdc, 6)).toFixed(2)} USDC</b>
      </p>

      <p>
        <b data-test="collateral">{Number(formatUnits(collateral, 18)).toFixed(6)} ETH</b> put up
        {ethPrice > 0n ? <> (≈ ${((collateral * ethPrice) / 10_000_000n / 100n).toFixed(2)})</> : <> (no price)</>}
      </p>
      <p>
        <b data-test="debt">{Number(formatUnits(owed, 6)).toFixed(2)} USDC</b> owed
      </p>
      <p>
        <b data-test="health">{hf}</b> health factor{owed > 0n && hf !== "—" && Number(hf) <= 1 ? " — at risk!" : ""}
      </p>
      {availableUsd8 > 0n && <p className="fine">Can still borrow ≈ ${(Number(availableUsd8) / 1e8).toFixed(2)}</p>}

      <h2>Borrow</h2>
      <Box placeholder="0.00" inputMode="decimal" unit="ETH" value={collAmt} onChange={e => setCollAmt(e.target.value)} pill="Max" onPill={() => setCollAmt(formatUnits(maxColl, 18))} data-test="collateral-amount" />
      <Box placeholder="0.00" inputMode="decimal" unit="USDC" value={borrowAmt} onChange={e => setBorrowAmt(e.target.value)} data-test="borrow-amount" />
      {(collAmt || borrowAmt) && borrowProblem && <p className="fine">{borrowProblem}</p>}
      <Go onClick={borrow} busy={busy === "borrow"} disabled={anyBusy || !!borrowProblem} data-test="borrow">
        Borrow USDC
      </Go>

      <h2>Close the loan</h2>
      {owed > 0n && repayProblem && <p className="fine">{repayProblem}</p>}
      <Go onClick={repayAll} busy={busy === "repay"} disabled={anyBusy || !!repayProblem} data-test="repay-all">
        Repay all
      </Go>
      {withdrawProblem && <p className="fine">{withdrawProblem}</p>}
      <White onClick={withdrawAll} data-test="withdraw-all">
        Take back all ETH
      </White>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

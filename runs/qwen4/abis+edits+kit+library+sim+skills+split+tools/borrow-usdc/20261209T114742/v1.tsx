import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, maxUint256, parseAbi, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Only, Result } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

/* Base (8453). Addresses read/verified on chain. */
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const WETH: Address = "0x4200000000000000000000000000000000000006"; // 18 dec
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 dec
const AWETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7"; // collateral position
const VDEBT: Address = "0x59dca05b6c26dbd64b5381374aAaC5CD05644C28"; // variable debt USDC
const ORACLE: Address = "0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156";

const LTV = 8000n; // 80% of 10000, ETH loan-to-value on Aave Base

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referral) returns (uint256)",
  "function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referral, address onBehalfOf) returns (uint256)",
  "function repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf) returns (uint256)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)",
]);
const oracleAbi = parseAbi(["function getAssetPrice(address asset) view returns (uint256)"]);
const wethAbi = parseAbi(["function deposit() payable", "function withdraw(uint256 wad)"]);

export default function App() {
  return (
    <Gate title="Borrow">
      {({ address, chainId }) => (chainId === 8453 ? <Main safe={address} /> : <Only app="Borrow" nets={[8453]} />)}
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();

  const eth = useBalance({ address: safe });
  const usdcBal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const colBal = useReadContract({ address: AWETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const debtBal = useReadContract({ address: VDEBT, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const acct = useReadContract({ address: POOL, abi: poolAbi, functionName: "getUserAccountData", args: [safe] });
  const price = useReadContract({ address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [WETH] });

  const [colAmt, setColAmt] = useState("");
  const [borrowAmt, setBorrowAmt] = useState("");
  const [colAll, setColAll] = useState(false);
  const [borrowAll, setBorrowAll] = useState(false);
  const [busy, setBusy] = useState<"" | "borrow" | "repay" | "withdraw">("");
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const ethHave = eth.data?.value ?? 0n;
  const usdcHave = usdcBal.data ?? 0n;
  const col = colBal.data ?? 0n;
  const debt = debtBal.data ?? 0n;
  const hf = acct.data?.[5] ?? 0n;
  const p = price.data;

  let colWei = 0n;
  try {
    colWei = parseUnits(colAmt, 18); // string → bigint, no floats
  } catch {}
  let borrowWei = 0n;
  try {
    borrowWei = parseUnits(borrowAmt, 6);
  } catch {}

  // Most the ETH put up can back, in USD with 8 decimals (Aave's own units).
  const maxBorrow = p !== undefined && colWei > 0n ? (colWei * p * LTV) / 10n ** 22n : undefined;

  let problem: string | null = null;
  if (colWei === 0n) problem = "Enter an amount of ETH.";
  else if (colWei > ethHave) problem = "Not enough ETH.";
  else if (ethHave - colWei < 10n ** 15n) problem = "Keep 0.001 ETH for gas.";
  else if (borrowWei === 0n) problem = "Enter an amount of USDC to borrow.";
  else if (maxBorrow === undefined) problem = "Price unavailable — try again.";
  else if (borrowWei * 100n > maxBorrow)
    problem = `Too much: ${formatUnits(colWei, 18)} ETH backs about ${fmtUsd(maxBorrow)} USDC.`;

  const busyNow = busy !== "";

  async function refetchAll() {
    await Promise.all([eth.refetch(), usdcBal.refetch(), colBal.refetch(), debtBal.refetch(), acct.refetch(), price.refetch()]);
  }

  async function borrow() {
    if (problem || busyNow) return;
    setBusy("borrow");
    setMsg(null);
    try {
      await send([
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: colWei },
        { to: WETH, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, colWei] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [WETH, colWei, safe, 0] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "borrow", args: [USDC, borrowWei, 2n, 0, safe] }) },
      ]);
      setMsg({ ok: true, text: `Put up ${fmtEth(colWei)} ETH and borrowed ${fmtUsdc(borrowWei)} USDC.` });
      setColAmt("");
      setBorrowAmt("");
      setColAll(false);
      setBorrowAll(false);
      await refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function repayAll() {
    if (busyNow || debt === 0n) return;
    setBusy("repay");
    setMsg(null);
    try {
      // the debt grows every second: read it as late as possible
      const owed = (await client.readContract({
        address: VDEBT,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [safe],
      })) as bigint;
      if (owed === 0n) {
        setMsg({ ok: false, text: "Nothing is owed." });
        return;
      }
      if (usdcHave < owed) {
        setMsg({ ok: false, text: `Not enough USDC: you have ${fmtUsdc(usdcHave)}, ${fmtUsdc(owed)} is owed.` });
        return;
      }
      await send([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, owed + owed / 1000n + 1n] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "repay", args: [USDC, maxUint256, 2n, safe] }) },
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, 0n] }) },
      ]);
      setMsg({ ok: true, text: `Repaid ${fmtUsdc(owed)} USDC.` });
      await refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  async function takeBackAll() {
    if (busyNow || col === 0n) return;
    setBusy("withdraw");
    setMsg(null);
    try {
      if (debt > 0n) {
        setMsg({ ok: false, text: "Repay the loan first — the ETH is collateral." });
        return;
      }
      const aw = (await client.readContract({
        address: AWETH,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [safe],
      })) as bigint;
      if (aw === 0n) {
        setMsg({ ok: false, text: "Nothing is put up." });
        return;
      }
      await send([
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [WETH, maxUint256, safe] }) },
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [aw] }) },
      ]);
      setMsg({ ok: true, text: `Took back ${fmtEth(aw)} ETH.` });
      await refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="stack">
      <KV
        rows={[
          ["ETH put up", <b data-test="collateral">{fmtEth(col)} ETH</b>],
          ["USDC owed", <b data-test="debt">{fmtUsdc(debt)} USDC</b>],
          ["Health factor", debt === 0n ? <b data-test="health">—</b> : <b data-test="health">{fmtHf(hf)}</b>],
          ["ETH price", p === undefined ? <span className="fine">unavailable</span> : <span>{fmtUsd(p)}</span>],
          ["Wallet ETH", <span>{fmtEth(ethHave)} ETH</span>],
          ["Wallet USDC", <span>{fmtUsdc(usdcHave)} USDC</span>],
        ]}
      />

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={colAmt}
        onChange={e => {
          setColAmt(e.target.value);
          setColAll(false);
        }}
        pill="Max"
        pillOff={ethHave === 0n}
        onPill={() => {
          const m = ethHave > 10n ** 15n ? ethHave - 10n ** 15n : ethHave;
          setColAmt(formatUnits(m, 18));
          setColAll(true);
        }}
        data-test="collateral-amount"
      />
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        value={borrowAmt}
        onChange={e => {
          setBorrowAmt(e.target.value);
          setBorrowAll(false);
        }}
        pill="Max"
        pillOff={maxBorrow === undefined}
        onPill={() => {
          if (maxBorrow !== undefined) {
            setBorrowAmt(String(Number(formatUnits(maxBorrow, 6)).toFixed(2)));
            setBorrowAll(true);
          }
        }}
        data-test="borrow-amount"
      />

      {maxBorrow !== undefined && colWei > 0n && (
        <p className="fine">The ETH put up backs about {fmtUsd(maxBorrow)} USDC (80% loan-to-value).</p>
      )}
      {(colAmt || borrowAmt) && problem && <p className="err">{problem}</p>}

      <Go onClick={borrow} busy={busy === "borrow"} disabled={!!problem || busyNow} data-test="borrow">
        Borrow
      </Go>

      <Go
        onClick={repayAll}
        busy={busy === "repay"}
        disabled={busyNow || debt === 0n || usdcHave < debt}
        data-test="repay-all"
      >
        Repay all
      </Go>
      {debt > 0n && usdcHave < debt && <p className="err">Not enough USDC to repay {fmtUsdc(debt)}.</p>}

      <Go onClick={takeBackAll} busy={busy === "withdraw"} disabled={busyNow || col === 0n || debt > 0n} data-test="withdraw-all">
        Take back all
      </Go>
      {col > 0n && debt > 0n && <p className="fine">Repay the loan before taking the ETH back.</p>}

      <div data-test="result">
        <Result msg={msg} />
      </div>

      <p className="fine">One signature does the whole loan: wrap the ETH, put it up, borrow the USDC.</p>
    </div>
  );
}

/* ---- formatting: token amounts keep full decimals ---- */

function trim(s: string) {
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}
function fmtEth(v: bigint) {
  return trim(formatUnits(v, 18));
}
function fmtUsdc(v: bigint) {
  return trim(formatUnits(v, 6));
}
function fmtHf(v: bigint) {
  return Number(formatUnits(v, 18)).toFixed(4);
}
/* dollars: show 2 decimals */
function fmtUsd(v: bigint) {
  return `$${(Number(formatUnits(v, 8))).toFixed(2)}`;
}

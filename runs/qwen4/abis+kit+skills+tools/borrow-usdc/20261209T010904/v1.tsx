import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  isAddress,
  maxUint256,
  parseUnits,
  type Address,
} from "viem";
import { useQuery } from "@tanstack/react-query";
import { useBalance, useReadContract, useReadContracts } from "wagmi";
import { Gate, Go, KV, Only, Result, Row, Rows, Box, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave V3 Pool, Base
const WETH: Address = "0x4200000000000000000000000000000000000006";
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // native USDC, 6 decimals
const A_WETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7"; // aWETH
const FEED: Address = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70"; // ETH/USD, 8 decimals

const poolAbi = [
  { name: "getUserAccountData", type: "function", stateMutability: "view", inputs: [{ name: "user", type: "address" }], outputs: [{ name: "", type: "uint256", internalType: "uint256" }, { name: "", type: "uint256", internalType: "uint256" }, { name: "", type: "uint256", internalType: "uint256" }, { name: "", type: "uint256", internalType: "uint256" }, { name: "", type: "uint256", internalType: "uint256" }, { name: "", type: "uint256", internalType: "uint256" }] },
  { name: "deposit", type: "function", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "onBehalfOf", type: "address" }, { name: "referral", type: "uint16" }], outputs: [] },
  { name: "borrow", type: "function", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "interestRateMode", type: "uint256" }, { name: "referralCode", type: "uint16" }, { name: "onBehalfOf", type: "address" }], outputs: [] },
  { name: "repay", type: "function", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "interestRateMode", type: "uint256" }, { name: "onBehalfOf", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
  { name: "withdraw", type: "function", stateMutability: "nonpayable", inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "to", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
];

// Base units (8 decimals) → dollars, no floating point on the way out.
function usd(base: bigint | undefined): string {
  if (base === undefined) return "…";
  const whole = base / 100_000_000n;
  const cents = (base % 100_000_000n) * 100n / 100_000_000n;
  return `$${whole.toLocaleString("en-US")}.${cents.toString().padStart(2, "0")}`;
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
  const client = useClient();

  const eth = useBalance({ address: safe });
  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const collateral = useReadContract({ address: A_WETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const acct = useReadContract({ address: POOL, abi: poolAbi, functionName: "getUserAccountData", args: [safe] });

  const debtBase = acct.data?.[1];
  const debt = useReadContract({
    address: POOL,
    abi: poolAbi,
    functionName: "getUserAccountData",
    args: [safe],
    query: { enabled: debtBase !== undefined && debtBase > 0n },
    select: (d) => {
      const debtBase = d[1];
      if (debtBase === 0n) return 0n;
      const totalCollateral = d[0];
      if (totalCollateral === 0n) return debtBase;
      const ltv = d[4];
      const ltvNum = ltv === 0n ? 8000n : ltv; // never divide by zero
      return (debtBase * 10000n) / ltvNum / 10n ** 2n; // base → USDC (6 decimals)
    },
  });

  const price = useQuery({
    queryKey: ["eth-usd"],
    queryFn: async () => {
      const r = (await client.readContract({ address: FEED, abi: [{ name: "latestRoundData", type: "function", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint80" }, { name: "", type: "int256" }, { name: "", type: "uint256" }, { name: "", type: "uint256" }, { name: "", type: "uint80" }] }] })) as readonly [bigint, bigint, bigint, bigint, bigint];
      return { raw: r[1], answeredInRound: r[4], roundId: r[0] };
    },
    staleTime: 60_000,
  });
  const priceRaw = price.data?.raw;
  const stale = price.data !== undefined && price.data.answeredInRound !== price.data.roundId;

  const all = useReadContracts({
    contracts: [
      { address: POOL, abi: poolAbi, functionName: "getReserveData", args: [WETH] },
      { address: POOL, abi: poolAbi, functionName: "getReserveData", args: [USDC] },
    ],
    query: {
      select: (d) => {
        const w = d[0].result as any;
        const u = d[1].result as any;
        return {
          debtVar: (w.variableDebtTokenAddress ?? w[9]) as Address,
          debtUsdc: (u.variableDebtTokenAddress ?? u[9]) as Address,
        };
      },
    },
  });
  const debtVarToken = all.data?.debtVar;
  const debtUsdcToken = all.data?.debtUsdc;

  const varDebt = useReadContract({
    address: debtVarToken,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
    query: { enabled: !!debtVarToken },
  });
  const varDebtUsdc = useReadContract({
    address: debtUsdcToken,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
    query: { enabled: !!debtUsdcToken },
  });

  const [collAmt, setCollAmt] = useState("");
  const [collAll, setCollAll] = useState(false);
  const [borAmt, setBorAmt] = useState("");
  const [borAll, setBorAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const ethBal = eth.data?.value ?? 0n;
  const usdcBal = usdc.data ?? 0n;
  const pos = collateral.data ?? 0n;
  const debtW = varDebt.data ?? 0n;
  const debtU = varDebtUsdc.data ?? 0n;

  function parseCoins(s: string, dec: number): bigint | null {
    try {
      return parseUnits(s, dec);
    } catch {
      return null;
    }
  }
  const coll = collAmt ? parseCoins(collAmt, 18) : null;
  const bor = borAmt ? parseCoins(borAmt, 6) : null;

  // What the wallet can back right now, in base units (8 decimals).
  const ethUsdBase = priceRaw !== undefined ? (ethBal * priceRaw) / 10n ** 10n : undefined;
  const posUsdBase = priceRaw !== undefined && pos > 0n ? ((pos * priceRaw) / 10n ** 10n) * 8000n / 10000n : undefined; // LTV 80%
  const maxNewBorrowBase = priceRaw !== undefined && coll !== null && coll > 0n ? ((coll * priceRaw) / 10n ** 10n) * 8000n / 10000n : undefined;
  const debtUsdcBase = debtU > 0n ? debtU : undefined;
  const debtBaseNow = debtUsdcBase !== undefined && priceRaw !== undefined ? (debtUsdcBase * priceRaw) / 10n ** 8n : undefined;

  const problems: string[] = [];
  if (coll !== null && coll <= 0n) problems.push("Enter an amount of ETH.");
  if (coll !== null && coll > ethBal) problems.push("Not enough ETH in the wallet (leave a little for gas).");
  if (bor !== null && bor <= 0n) problems.push("Enter an amount of USDC.");
  if (bor !== null && bor > 0n) {
    if (coll === null || coll <= 0n) problems.push("Put up ETH first, then borrow.");
    else if (maxNewBorrowBase !== undefined && usd(maxNewBorrowBase) !== "$0.00" && usd(maxNewBorrowBase) < usd(bor * 100n))
      problems.push(`Too much: your ETH backs at most ${usd(maxNewBorrowBase)} (80% LTV).`);
  }
  const borrowProblem = problems.length ? problems.join(" ") : null;

  // Health factor preview after a borrow.
  let preview: { hf: bigint; debt: bigint; debtUsd: string } | null = null;
  if (bor !== null && bor > 0n && coll !== null && coll > 0n) {
    const newColl = pos + coll;
    const newDebtUsdc = debtU + bor;
    const newDebtBase = debtBaseNow ?? 0n;
    const addedBase = (bor * 100n * (priceRaw ?? 0n)) / 10n ** 8n;
    const newTotalBase = newDebtBase + addedBase;
    const newCollBase = newColl * (priceRaw ?? 0n) / 10n ** 10n;
    preview =
      priceRaw !== undefined && newTotalBase > 0n
        ? { hf: (newCollBase * 8000n / 10000n * 10n ** 18n) / newTotalBase, debt: newDebtUsdc, debtUsd: usd(newTotalBase) }
        : null;
  }

  const usdBalance = ethUsdBase !== undefined ? usd(ethUsdBase) : "price unavailable";
  const usdCollateral = priceRaw !== undefined && pos > 0n ? usd((pos * priceRaw) / 10n ** 10n) : pos > 0n ? "price unavailable" : "—";
  const usdDebt = debtBaseNow !== undefined ? usd(debtBaseNow) : debtU > 0n ? "price unavailable" : "—";

  async function refetchAll() {
    await Promise.all([eth.refetch(), usdc.refetch(), collateral.refetch(), acct.refetch(), debt.refetch(), varDebt.refetch(), varDebtUsdc.refetch(), all.refetch(), price.refetch()]);
  }

  async function borrow() {
    if (!borrowProblem || coll === null || bor === null) return;
    setBusy(true);
    setMsg(null);
    try {
      const calls: Call[] = [
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "deposit", args: [WETH, collAll ? ethBal : coll, safe, 0] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "borrow", args: [USDC, borAll ? maxBorrow : bor, 2, 0, safe] }) },
      ];
      await send(calls);
      setMsg({ ok: true, text: `Put up ${formatUnits(collAll ? ethBal : coll, 18)} ETH and borrowed ${formatUnits(borAll ? maxBorrow : bor, 6)} USDC.` });
      setCollAmt("");
      setBorAmt("");
      setCollAll(false);
      setBorAll(false);
      await refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const maxBorrow = borAll && coll !== null && coll > 0n && maxNewBorrowBase !== undefined && priceRaw !== undefined ? (maxNewBorrowBase * 10n ** 6n) / priceRaw : 0n;

  async function repayAll() {
    setBusy(true);
    setMsg(null);
    try {
      // Read the exact debt just before sending; never approve more than that.
      const [rW, rU] = await Promise.all([
        client.readContract({ address: debtVarToken ?? POOL, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
        client.readContract({ address: debtUsdcToken ?? USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
      ]);
      const total = rW + rU;
      if (total === 0n) {
        setMsg({ ok: false, text: "Nothing is owed." });
        return;
      }
      const calls: Call[] = [];
      if (debtVarToken && rW > 0n) {
        const allow = await client.readContract({ address: debtVarToken, abi: erc20Abi, functionName: "allowance", args: [safe, POOL] });
        if (allow < rW) calls.push({ to: debtVarToken, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, rW] }) });
        calls.push({ to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "repay", args: [WETH, rW, 2, safe] }) });
      }
      if (debtUsdcToken && rU > 0n) {
        const allow = await client.readContract({ address: debtUsdcToken, abi: erc20Abi, functionName: "allowance", args: [safe, POOL] });
        if (allow < rU) calls.push({ to: debtUsdcToken, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, rU] }) });
        calls.push({ to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "repay", args: [USDC, rU, 2, safe] }) });
      }
      if (total > usdcBal) {
        setMsg({ ok: false, text: `Not enough USDC: you owe ${formatUnits(total, 6)} and hold ${formatUnits(usdcBal, 6)}.` });
        return;
      }
      await send(calls);
      setMsg({ ok: true, text: `Repaid ${formatUnits(total, 6)} USDC. Nothing is owed.` });
      await refetchAll();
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
      if (debtW + debtU > 0n) {
        setMsg({ ok: false, text: "Repay your debt before taking the ETH back." });
        return;
      }
      const shares = await client.readContract({ address: A_WETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
      if (shares === 0n) {
        setMsg({ ok: false, text: "No ETH is put up." });
        return;
      }
      await send([{ to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [WETH, shares, safe] }) }]);
      setMsg({ ok: true, text: `Took back ${formatUnits(shares, 18)} ETH.` });
      await refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const hf = acct.data?.[5];
  const hfText = hf !== undefined && hf < 10n ** 30n ? formatUnits(hf, 18) : "—";

  return (
    <div className="stack">
      <Rows>
        <Row title="ETH in wallet" right={`${formatUnits(ethBal, 4, 18)} ETH`} rightSub={priceRaw !== undefined ? usdBalance : "price unavailable"} data-test="eth-balance" />
        <Row title="USDC in wallet" right={`${formatUnits(usdcBal, 6)} USDC`} data-test="usdc-balance" />
        <Row title="ETH put up" right={`${formatUnits(pos, 4, 18)} ETH`} rightSub={usdCollateral} data-test="collateral" />
        <Row title="USDC owed" right={`${formatUnits(debtW + debtU, 6)} USDC`} rightSub={usdDebt} data-test="debt" />
        <Row title="Health factor" right={hfText} rightSub={hf !== undefined && hf < 10n ** 30n ? (hf > 10n ** 18n ? "Safe" : "Unsafe") : undefined} data-test="health" />
      </Rows>
      <p className="fine">
        ETH price <b data-test="eth-price">{priceRaw !== undefined ? usd(priceRaw) : "…"}</b>
        {stale ? " (stale)" : ""}
      </p>

      <h2>Borrow</h2>
      <Box placeholder="0.00" inputMode="decimal" unit="ETH" value={collAmt} onChange={e => { setCollAmt(e.target.value); setCollAll(false); }} pill="Max" onPill={() => { setCollAmt(formatUnits(ethBal, 18)); setCollAll(true); }} data-test="collateral-amount" />
      <Box placeholder="0.00" inputMode="decimal" unit="USDC" value={borAmt} onChange={e => { setBorAmt(e.target.value); setBorAll(false); }} pill="Max" onPill={() => { const m = coll !== null && coll > 0n ? ((coll * (priceRaw ?? 0n) * 8000n) / (10n ** 10n * 10000n)) : 0n; setBorAmt(priceRaw && priceRaw > 0n ? formatUnits((m * 10n ** 6n) / priceRaw, 6) : "0"); setBorAll(true); }} data-test="borrow-amount" />
      {(borAmt || collAmt) && preview && <KV rows={[["You put up", `${formatUnits(collAll ? ethBal : coll ?? 0n, 4, 18)} ETH`], ["You owe after", `${formatUnits(preview.debt, 6)} USDC`], ["Health after", formatUnits(preview.hf, 18)]]} />}
      {collAmt && coll !== null && coll > ethBal && <p className="err">Not enough ETH (leave a little for gas).</p>}
      {borAmt && borrowProblem && <p className="err">{borrowProblem}</p>}
      <Go onClick={borrow} busy={busy} disabled={!!borrowProblem || coll === null || bor === null || priceRaw === undefined} data-test="borrow">
        Borrow
      </Go>

      <h2>Manage</h2>
      <Go onClick={repayAll} busy={busy} disabled={debtW + debtU === 0n || debtW + debtU > usdcBal} data-test="repay-all">
        Repay all
      </Go>
      {debtW + debtU > usdcBal && debtW + debtU > 0n && <p className="fine">You owe {formatUnits(debtW + debtU, 6)} USDC but hold {formatUnits(usdcBal, 6)}.</p>}
      <Go onClick={withdrawAll} busy={busy} disabled={pos === 0n || debtW + debtU > 0n} data-test="withdraw-all">
        Take back all
      </Go>
      {pos > 0n && debtW + debtU > 0n && <p className="fine">Repay your debt first.</p>}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

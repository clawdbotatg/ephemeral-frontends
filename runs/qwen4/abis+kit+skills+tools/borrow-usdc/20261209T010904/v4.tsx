import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, parseUnits, type Address } from "viem";
import { useQuery } from "@tanstack/react-query";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Only, Result, Row, Rows } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave V3 Pool, Base
const WETH: Address = "0x4200000000000000000000000000000000000006";
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // native USDC, 6 decimals
const A_WETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7"; // aWETH
const FEED: Address = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70"; // ETH/USD, 8 decimals

const poolAbi = [
  {
    name: "getUserAccountData",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "user", type: "address" }],
    outputs: [
      { name: "", type: "uint256" },
      { name: "", type: "uint256" },
      { name: "", type: "uint256" },
      { name: "", type: "uint256" },
      { name: "", type: "uint256" },
      { name: "", type: "uint256" },
    ],
  },
  {
    name: "getReserveData",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      { name: "", type: "uint256" },
      { name: "", type: "uint128" },
      { name: "", type: "uint128" },
      { name: "", type: "uint128" },
      { name: "", type: "uint128" },
      { name: "", type: "uint128" },
      { name: "", type: "uint40" },
      { name: "", type: "uint16" },
      { name: "", type: "address" },
      { name: "", type: "address" },
      { name: "", type: "address" },
      { name: "", type: "address" },
      { name: "", type: "uint128" },
      { name: "", type: "uint128" },
      { name: "", type: "uint128" },
    ],
  },
  {
    name: "deposit",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "onBehalfOf", type: "address" }, { name: "referral", type: "uint16" }],
    outputs: [],
  },
  {
    name: "borrow",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "interestRateMode", type: "uint256" }, { name: "referralCode", type: "uint16" }, { name: "onBehalfOf", type: "address" }],
    outputs: [],
  },
  {
    name: "repay",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "interestRateMode", type: "uint256" }, { name: "onBehalfOf", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "withdraw",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }, { name: "to", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const feedAbi = [
  {
    name: "latestRoundData",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint80" }, { name: "", type: "int256" }, { name: "", type: "uint256" }, { name: "", type: "uint256" }, { name: "", type: "uint80" }],
  },
] as const;

// Base units (8 decimals) → dollars, no floating point.
function usd(base: bigint): string {
  const whole = base / 100_000_000n;
  const cents = ((base % 100_000_000n) * 100n) / 100_000_000n;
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

  // Variable debt tokens, then exact debt amounts.
  const wRes = useReadContract({ address: POOL, abi: poolAbi, functionName: "getReserveData", args: [WETH] });
  const uRes = useReadContract({ address: POOL, abi: poolAbi, functionName: "getReserveData", args: [USDC] });
  const debtVarToken = wRes.data?.[10] as Address | undefined;
  const debtUsdcToken = uRes.data?.[10] as Address | undefined;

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

  const price = useQuery({
    queryKey: ["eth-usd"],
    queryFn: async () => {
      const r = await client.readContract({ address: FEED, abi: feedAbi, functionName: "latestRoundData" });
      return { raw: r[1], answeredInRound: r[4], roundId: r[0] };
    },
    staleTime: 60_000,
  });
  const priceRaw = price.data?.raw;
  const stale = price.data !== undefined && price.data.answeredInRound !== price.data.roundId;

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

  // Max new borrow in base units (8 decimals): 80% LTV on the ETH being put up.
  const maxNewBorrowBase =
    priceRaw !== undefined && coll !== null && coll > 0n ? (((coll * priceRaw) / 10n ** 10n) * 8000n) / 10000n : undefined;
  const maxBorrow = maxNewBorrowBase !== undefined ? (maxNewBorrowBase * 10n ** 6n) / priceRaw! : 0n;

  const problems: string[] = [];
  if (coll !== null && coll <= 0n) problems.push("Enter an amount of ETH.");
  if (coll !== null && coll > ethBal) problems.push("Not enough ETH in the wallet (leave a little for gas).");
  if (bor !== null && bor <= 0n) problems.push("Enter an amount of USDC.");
  if (bor !== null && bor > 0n) {
    if (coll === null || coll <= 0n) problems.push("Put up ETH first, then borrow.");
    else if (maxNewBorrowBase !== undefined && bor * 100n > maxNewBorrowBase)
      problems.push(`Too much: your ETH backs at most ${usd(maxNewBorrowBase)} (80% LTV).`);
  }
  const borrowProblem = problems.length ? problems.join(" ") : null;

  // Health factor preview after the borrow.
  let preview: { hf: bigint; debt: bigint } | null = null;
  if (bor !== null && bor > 0n && coll !== null && coll > 0n && priceRaw !== undefined && priceRaw > 0n) {
    const newCollBase = ((pos + coll) * priceRaw) / 10n ** 10n;
    const newDebtBase = (((debtU + bor) * 100n) / 1n) * priceRaw / 100n / 10n ** 6n; // USDC ≈ USD
    preview =
      newDebtBase > 0n
        ? { hf: ((newCollBase * 8000n) / 10000n) * (10n ** 18n) / newDebtBase, debt: debtU + bor }
        : null;
  }

  const ethUsdBase = priceRaw !== undefined ? (ethBal * priceRaw) / 10n ** 10n : undefined;
  const usdCollateral = priceRaw !== undefined && pos > 0n ? usd((pos * priceRaw) / 10n ** 10n) : pos > 0n ? "price unavailable" : "—";
  const debtBaseNow = priceRaw !== undefined && debtU > 0n ? (debtU * priceRaw) / 10n ** 8n : undefined;
  const usdDebt = debtBaseNow !== undefined ? usd(debtBaseNow) : debtU > 0n ? "price unavailable" : "—";

  async function refetchAll() {
    await Promise.all([
      eth.refetch(),
      usdc.refetch(),
      collateral.refetch(),
      acct.refetch(),
      wRes.refetch(),
      uRes.refetch(),
      varDebt.refetch(),
      varDebtUsdc.refetch(),
      price.refetch(),
    ]);
  }

  async function borrow() {
    if (!borrowProblem || coll === null || bor === null) return;
    setBusy(true);
    setMsg(null);
    try {
      const collSend = collAll ? ethBal : coll;
      const borSend = borAll ? maxBorrow : bor;
      const calls: Call[] = [
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "deposit", args: [WETH, collSend, safe, 0n] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "borrow", args: [USDC, borSend, 2n, 0n, safe] }) },
      ];
      await send(calls);
      setMsg({ ok: true, text: `Put up ${formatUnits(collSend, 18)} ETH and borrowed ${formatUnits(borSend, 6)} USDC.` });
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

  async function repayAll() {
    setBusy(true);
    setMsg(null);
    try {
      // Read the exact debt just before sending; approve exactly that, never more.
      const [rW, rU] = await Promise.all([
        debtVarToken
          ? client.readContract({ address: debtVarToken, abi: erc20Abi, functionName: "balanceOf", args: [safe] })
          : Promise.resolve(0n),
        debtUsdcToken
          ? client.readContract({ address: debtUsdcToken, abi: erc20Abi, functionName: "balanceOf", args: [safe] })
          : Promise.resolve(0n),
      ]);
      const total = rW + rU;
      if (total === 0n) {
        setMsg({ ok: false, text: "Nothing is owed." });
        return;
      }
      if (total > usdcBal) {
        setMsg({ ok: false, text: `Not enough USDC: you owe ${formatUnits(total, 6)} and hold ${formatUnits(usdcBal, 6)}.` });
        return;
      }
      const calls: Call[] = [];
      if (debtVarToken && rW > 0n) {
        const allow = await client.readContract({ address: debtVarToken, abi: erc20Abi, functionName: "allowance", args: [safe, POOL] });
        if (allow < rW) calls.push({ to: debtVarToken, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, rW] }) });
        calls.push({ to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "repay", args: [WETH, rW, 2n, safe] }) });
      }
      if (debtUsdcToken && rU > 0n) {
        const allow = await client.readContract({ address: debtUsdcToken, abi: erc20Abi, functionName: "allowance", args: [safe, POOL] });
        if (allow < rU) calls.push({ to: debtUsdcToken, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, rU] }) });
        calls.push({ to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "repay", args: [USDC, rU, 2n, safe] }) });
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
        <Row
          title="ETH in wallet"
          right={`${formatUnits(ethBal, 18)} ETH`}
          rightSub={ethUsdBase !== undefined ? usd(ethUsdBase) : "price unavailable"}
          data-test="eth-balance"
        />
        <Row title="USDC in wallet" right={`${formatUnits(usdcBal, 6)} USDC`} data-test="usdc-balance" />
        <Row title="ETH put up" right={`${formatUnits(pos, 18)} ETH`} rightSub={usdCollateral} data-test="collateral" />
        <Row title="USDC owed" right={`${formatUnits(debtW + debtU, 6)} USDC`} rightSub={usdDebt} data-test="debt" />
        <Row
          title="Health factor"
          right={hfText}
          rightSub={hf !== undefined && hf < 10n ** 30n ? (hf > 10n ** 18n ? "Safe" : "Unsafe") : undefined}
          data-test="health"
        />
      </Rows>
      <p className="fine">
        ETH price <b data-test="eth-price">{priceRaw !== undefined ? usd(priceRaw) : "…"}</b>
        {stale ? " (stale)" : ""}
      </p>

      <h2>Borrow</h2>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={collAmt}
        onChange={(e) => {
          setCollAmt(e.target.value);
          setCollAll(false);
        }}
        pill="Max"
        onPill={() => {
          setCollAmt(formatUnits(ethBal, 18));
          setCollAll(true);
        }}
        data-test="collateral-amount"
      />
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        value={borAmt}
        onChange={(e) => {
          setBorAmt(e.target.value);
          setBorAll(false);
        }}
        pill="Max"
        onPill={() => {
          setBorAmt(formatUnits(maxBorrow, 6));
          setBorAll(true);
        }}
        data-test="borrow-amount"
      />
      {(borAmt || collAmt) && preview && (
        <KV
          rows={[
            ["You put up", `${formatUnits(collAll ? ethBal : coll ?? 0n, 18)} ETH`],
            ["You owe after", `${formatUnits(preview.debt, 6)} USDC`],
            ["Health after", formatUnits(preview.hf, 18)],
          ]}
        />
      )}
      {collAmt && coll !== null && coll > ethBal && <p className="err">Not enough ETH (leave a little for gas).</p>}
      {borAmt && borrowProblem && <p className="err">{borrowProblem}</p>}
      <Go onClick={borrow} busy={busy} disabled={!!borrowProblem || coll === null || bor === null || priceRaw === undefined} data-test="borrow">
        Borrow
      </Go>

      <h2>Manage</h2>
      <Go onClick={repayAll} busy={busy} disabled={debtW + debtU === 0n || debtW + debtU > usdcBal} data-test="repay-all">
        Repay all
      </Go>
      {debtW + debtU > usdcBal && debtW + debtU > 0n && (
        <p className="fine">
          You owe {formatUnits(debtW + debtU, 6)} USDC but hold {formatUnits(usdcBal, 6)}.
        </p>
      )}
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

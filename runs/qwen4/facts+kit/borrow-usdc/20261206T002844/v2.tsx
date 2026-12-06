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
import { Box, Gate, Go, KV, Only, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

/* ---- Base (8453) ---- */
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const WETH: Address = "0x4200000000000000000000000000000000000006";
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool
const A_WETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7"; // the ETH put up
const DEBT_USDC: Address = "0x59dca05b6c26dbd64b5381374aAaC5CD05644C28"; // variable debt USDC
const ORACLE: Address = "0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156"; // Aave price oracle

const VAR = 2n; // variable interest rate mode
const LTV = 80n; // ETH's loan-to-value on Aave Base, in %
const GAS_KEEP = 10n ** 15n; // 0.001 ETH left in the wallet so gas is paid
const HUGE = 10n ** 30n;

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
    outputs: [{ name: "totalRepaid", type: "uint256" }],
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
    outputs: [{ name: "withdrawnAmount", type: "uint256" }],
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
    inputs: [{ name: "amount", type: "uint256" }],
    outputs: [],
  },
] as const;

const oracleAbi = [
  {
    type: "function",
    name: "getAssetPrice",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [{ name: "price", type: "uint256" }],
  },
] as const;

/* bigint in, fixed string out — no floats anywhere */
function fixed(v: bigint, decimals: number, shown: number): string {
  const s = formatUnits(v, decimals);
  const dot = s.indexOf(".");
  const whole = dot < 0 ? s : s.slice(0, dot);
  const frac = (dot < 0 ? "" : s.slice(dot + 1)).padEnd(shown, "0").slice(0, shown);
  return `${whole}.${frac}`;
}

/* typed text -> bigint, or null when it is not a number this token can hold */
function toAmount(text: string, decimals: number): bigint | null {
  let t = text.trim().replace(/,/g, ".");
  if (t.endsWith(".")) t = t.slice(0, -1);
  if (t === "") return 0n;
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  try {
    return parseUnits(t, decimals);
  } catch {
    return null; // more decimals than the token has
  }
}

/* coll (1e-18 ETH) x price (1e-8 USD) x 80% -> USDC units (1e-6) */
function capFor(coll: bigint, price: bigint): bigint {
  return (coll * price * LTV) / (100n * 10n ** 20n);
}

export default function App() {
  return (
    <Gate title="Borrow USDC">
      {({ address, chainId }) =>
        chainId === 8453 ? <Borrow safe={address} /> : <Only app="Borrow USDC" nets={[8453]} />
      }
    </Gate>
  );
}

function Borrow({ safe }: { safe: Address }) {
  const client = useClient();

  const eth = useBalance({ address: safe });
  const supplied = useReadContract({ address: A_WETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const owed = useReadContract({ address: DEBT_USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const usdcBal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const account = useReadContract({ address: POOL, abi: poolAbi, functionName: "getUserAccountData", args: [safe] });
  const price = useReadContract({ address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [WETH] });

  const [collIn, setCollIn] = useState("");
  const [borrowIn, setBorrowIn] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const ethBal = eth.data?.value ?? 0n;
  const collBal = supplied.data ?? 0n;
  const debtBal = owed.data ?? 0n;
  const walletUsdc = usdcBal.data ?? 0n;
  const p = price.data;
  const hf = account.data?.[5];

  const maxColl = ethBal > GAS_KEEP ? ethBal - GAS_KEEP : ethBal;
  const collAmt = toAmount(collIn, 18);
  const borrowAmt = toAmount(borrowIn, 6);
  const cap = collAmt && collAmt > 0n && p !== undefined ? capFor(collAmt, p) : undefined;

  /* --- can we borrow? --- */
  let borrowErr: string | null = null;
  if (collIn.trim() === "" || borrowIn.trim() === "") {
    borrowErr = collIn.trim() === "" ? "Enter how much ETH to put up." : "Enter how much USDC to borrow.";
  } else if (collAmt === null) borrowErr = "That is not an ETH amount (try 1.5).";
  else if (ethBal <= GAS_KEEP) borrowErr = "Not enough ETH in the wallet for gas.";
  else if (collAmt === 0n) borrowErr = "The amount must be above 0.";
  else if (collAmt > ethBal) borrowErr = `Only ${fixed(ethBal, 18, 4)} ETH in the wallet.`;
  else if (borrowAmt === null) borrowErr = "That is not a USDC amount (try 1200.50).";
  else if (borrowAmt === 0n) borrowErr = "The amount must be above 0.";
  else if (p === undefined) borrowErr = "Reading the ETH price…";
  else if (cap !== undefined && borrowAmt > cap)
    borrowErr = `That ETH backs at most ${fixed(cap, 6, 2)} USDC at ${LTV}% LTV.`;

  /* --- can we repay? (debt grows until it lands) --- */
  const need = debtBal + debtBal / 1000n + 1n;
  const repayErr =
    debtBal === 0n
      ? "Nothing is owed."
      : walletUsdc < need
        ? `Needs ${fixed(need, 6, 2)} USDC; the wallet has ${fixed(walletUsdc, 6, 2)}.`
        : null;

  /* --- can we take the ETH back? --- */
  const withdrawErr =
    debtBal > 0n ? "Repay the debt first." : collBal === 0n ? "Nothing has been put up yet." : null;

  const healthText =
    debtBal === 0n || hf === undefined || hf > HUGE ? "—" : fixed(hf, 18, 4);

  async function refresh() {
    await Promise.all([
      eth.refetch(),
      supplied.refetch(),
      owed.refetch(),
      usdcBal.refetch(),
      account.refetch(),
      price.refetch(),
    ]);
  }

  /* put up + borrow: one batch, one signature */
  async function doBorrow() {
    const coll = collAmt ?? 0n;
    const bor = borrowAmt ?? 0n;
    if (busy || borrowErr || coll <= 0n || bor <= 0n) return;
    setBusy(true);
    setMsg(null);
    try {
      const calls: Call[] = [
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: coll },
        { to: WETH, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, coll] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [WETH, coll, safe, 0] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "borrow", args: [USDC, bor, VAR, 0, safe] }) },
      ];
      await send(calls);
      setMsg({ ok: true, text: `Put up ${fixed(coll, 18, 4)} ETH and borrowed ${fixed(bor, 6, 2)} USDC.` });
      setCollIn("");
      setBorrowIn("");
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  /* repay all: read the debt now, approve a hair over it, repay max, clear the approval */
  async function doRepay() {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const owedNow = await client.readContract({
        address: DEBT_USDC,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [safe],
      });
      if (owedNow === 0n) {
        setMsg({ ok: false, text: "Nothing is owed." });
        return;
      }
      const haveNow = await client.readContract({
        address: USDC,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [safe],
      });
      const approveFor = owedNow + owedNow / 1000n + 1n;
      if (haveNow < approveFor) {
        setMsg({ ok: false, text: `Needs ${fixed(approveFor, 6, 2)} USDC; the wallet has ${fixed(haveNow, 6, 2)}.` });
        return;
      }
      await send([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, approveFor] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "repay", args: [USDC, maxUint256, VAR, safe] }) },
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, 0n] }) },
      ]);
      setMsg({ ok: true, text: `Repaid ${fixed(owedNow, 6, 2)} USDC. Nothing is owed.` });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  /* take back all: pull the whole position, unwrap the WETH read just before sending */
  async function doWithdraw() {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const [shares, owedNow] = await Promise.all([
        client.readContract({ address: A_WETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
        client.readContract({ address: DEBT_USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
      ]);
      if (shares === 0n) {
        setMsg({ ok: false, text: "Nothing has been put up yet." });
        return;
      }
      if (owedNow > 0n) {
        setMsg({ ok: false, text: "Repay the debt first." });
        return;
      }
      await send([
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [WETH, maxUint256, safe] }) },
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [shares] }) },
      ]);
      setMsg({ ok: true, text: `Took back ${fixed(shares, 18, 4)} ETH.` });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const typed = collIn.trim() !== "" || borrowIn.trim() !== "";

  return (
    <div className="stack">
      <h2>Borrow USDC against ETH</h2>

      <p className="fine">
        In the wallet <b data-test="wallet-eth">{fixed(ethBal, 18, 4)} ETH</b> and{" "}
        <b data-test="wallet-usdc">{fixed(walletUsdc, 6, 2)} USDC</b>
      </p>

      <p className="big">
        <b data-test="collateral">{fixed(collBal, 18, 4)} ETH</b> put up
      </p>
      <p className="big">
        <b data-test="debt">{fixed(debtBal, 6, 2)} USDC</b> owed
      </p>
      <p className="fine">
        Health factor <b data-test="health">{healthText}</b> · over 1 is safe
      </p>

      <KV
        rows={[
          ["ETH price", p === undefined ? "—" : `${fixed(p, 8, 2)} USD`],
          ["LTV on ETH", `${LTV}%`],
          ["Max you can borrow", cap === undefined ? "—" : `${fixed(cap, 6, 2)} USDC`],
        ]}
      />

      <Box
        value={collIn}
        onChange={(e) => setCollIn(e.target.value)}
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        pill="Max"
        pillOff={maxColl === 0n}
        onPill={() => setCollIn(formatUnits(maxColl, 18))}
        data-test="collateral-amount"
      />
      <Box
        value={borrowIn}
        onChange={(e) => setBorrowIn(e.target.value)}
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        pill="Max"
        pillOff={cap === undefined || cap < 10000n}
        onPill={() => cap !== undefined && setBorrowIn(formatUnits((cap / 10000n) * 10000n, 6))}
        data-test="borrow-amount"
      />

      {collAmt !== null && collAmt > 0n && cap !== undefined && !borrowErr && (
        <p className="fine">That ETH backs up to {fixed(cap, 6, 2)} USDC at {LTV}% LTV.</p>
      )}
      {typed && borrowErr && <p className="err">{borrowErr}</p>}

      <Go onClick={doBorrow} busy={busy} disabled={!!borrowErr} data-test="borrow">
        Put up &amp; borrow
      </Go>

      <White onClick={doRepay} data-test="repay-all">
        Repay all
      </White>
      <p className="fine">
        {debtBal === 0n
          ? "Nothing is owed."
          : `Pays ${fixed(debtBal, 6, 2)} USDC plus a little for growth, then clears the approval.`}
        {repayErr && debtBal > 0n ? ` ${repayErr}` : ""}
      </p>

      <White onClick={doWithdraw} data-test="withdraw-all">
        Take back all
      </White>
      <p className="fine">
        {withdrawErr ? withdrawErr : `Returns the ${fixed(collBal, 18, 4)} ETH to the wallet.`}
      </p>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, maxUint256, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result, White } from "./ui";
import { errText, send } from "./tx";

// Aave v3 on Base — all addresses verified on chain (see research notes).
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const WETH: Address = "0x4200000000000000000000000000000000000006";
const AWETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7";
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const DEBT_USDC: Address = "0x59dca05b6c26dbd64b5381374aAaC5CD05644C28";
const ORACLE: Address = "0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156";

const HEADROOM = 1000000000000000n; // 0.001 ETH kept back for gas
const LTV_BPS = 80n; // stay under the real 81% cap
const DUST = 1000000n; // 0.000000000001 WETH left behind on unwrap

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

const wethAbi = [
  { type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [{ name: "wadm", type: "uint256" }],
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

function tryParse(s: string, decimals: number): bigint | null {
  const t = s.trim();
  if (!t) return null;
  try {
    return parseUnits(t, decimals);
  } catch {
    return null;
  }
}

export default function App() {
  return (
    <Gate title="Aave Borrow">
      {({ address, chainId }) =>
        chainId === 8453 ? <Aave safe={address} /> : <Only app="Aave Borrow" nets={[8453]} />
      }
    </Gate>
  );
}

function Aave({ safe }: { safe: Address }) {
  const eth = useBalance({ address: safe });
  const coll = useReadContract({ address: AWETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const owed = useReadContract({ address: DEBT_USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const acct = useReadContract({ address: POOL, abi: poolAbi, functionName: "getUserAccountData", args: [safe] });
  const price = useReadContract({ address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [WETH] });

  const [amtEth, setAmtEth] = useState("");
  const [amtUsdc, setAmtUsdc] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const ethBal = eth.data?.value ?? 0n;
  const collAmt = coll.data ?? 0n;
  const debtAmt = owed.data ?? 0n;
  const usdcBal = usdc.data ?? 0n;
  const p = price.data ?? 0n; // ETH in USD, 8 decimals
  const hf = acct.data?.[5];
  const hfText = hf === undefined || hf === maxUint256 ? "—" : Number(formatUnits(hf, 18)).toFixed(4);

  const ethWei = tryParse(amtEth, 18);
  const usdcWei = tryParse(amtUsdc, 6);
  const touched = amtEth.trim() !== "" || amtUsdc.trim() !== "";

  // Most USDC the (existing + new) ETH collateral can back, in 6-dec units.
  let maxBorrow = 0n;
  if (p > 0n) {
    const collBase = (acct.data?.[0] ?? 0n) + (ethWei ?? 0n) * p; // USD, 8 dec
    const debtBase = acct.data?.[1] ?? 0n;
    const cap = (collBase * LTV_BPS) / 100n;
    if (cap > debtBase) maxBorrow = (cap - debtBase) / 100000000n;
  }

  let problem: string | null = null;
  if (touched) {
    if (ethWei === null) problem = "Enter a valid ETH amount.";
    else if (ethWei === 0n) problem = "Enter an ETH amount.";
    else if (ethWei + HEADROOM > ethBal) problem = "Not enough ETH — keep about 0.001 ETH for gas.";
    else if (usdcWei === null) problem = "Enter a valid USDC amount.";
    else if (usdcWei === 0n) problem = "Enter a USDC amount.";
    else if (p === 0n) problem = "ETH price unavailable, cannot check the loan.";
    else if (usdcWei > maxBorrow)
      problem = `Too much — this ETH backs at most ${formatUnits(maxBorrow, 6)} USDC.`;
  }

  async function refresh() {
    await Promise.all([
      eth.refetch(),
      coll.refetch(),
      owed.refetch(),
      usdc.refetch(),
      acct.refetch(),
      price.refetch(),
    ]);
  }

  async function borrow() {
    if (busy || problem || ethWei === null || usdcWei === null) return;
    setBusy(true);
    setMsg(null);
    try {
      await send([
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: ethWei },
        {
          to: WETH,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, ethWei] }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "supply",
            args: [WETH, ethWei, safe, 0],
          }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "borrow",
            args: [USDC, usdcWei, 2n, 0, safe],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Supplied ${amtEth.trim()} ETH and borrowed ${amtUsdc.trim()} USDC.` });
      setAmtEth("");
      setAmtUsdc("");
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function repayAll() {
    if (busy) return;
    if (debtAmt === 0n) {
      setMsg({ ok: false, text: "Nothing is owed." });
      return;
    }
    if (usdcBal < debtAmt) {
      setMsg({ ok: false, text: "Not enough USDC in the wallet to repay the debt." });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      // The debt grows every second; approve a little extra, then clean up.
      const allowance = debtAmt + debtAmt / 1000n + 1n;
      await send([
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, allowance] }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "repay",
            args: [USDC, maxUint256, 2n, safe],
          }),
        },
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, 0n] }),
        },
      ]);
      setMsg({ ok: true, text: "Repaid the whole USDC debt." });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdrawAll() {
    if (busy) return;
    if (debtAmt > 0n) {
      setMsg({ ok: false, text: "Repay the debt before taking the ETH back." });
      return;
    }
    if (collAmt <= DUST) {
      setMsg({ ok: false, text: "No collateral to take back." });
      return;
    }
    const amt = collAmt - DUST; // leave a dust buffer; the balance can grow between read and send
    setBusy(true);
    setMsg(null);
    try {
      await send([
        {
          to: POOL,
          data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [WETH, maxUint256, safe] }),
        },
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [amt] }) },
      ]);
      setMsg({ ok: true, text: "Took all the ETH collateral back." });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        Collateral <b data-test="collateral">{formatUnits(collAmt, 18)} ETH</b>
      </p>
      <p className="fine">
        Debt <b data-test="debt">{formatUnits(debtAmt, 6)} USDC</b>
      </p>
      <p className="fine">
        Health factor <b data-test="health">{hfText}</b>
      </p>
      <p className="fine">
        ETH price <b>{p > 0n ? `$${Number(formatUnits(p, 8)).toFixed(2)}` : "—"}</b>
      </p>

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amtEth}
        onChange={e => setAmtEth(e.target.value)}
        pill="Max"
        onPill={() => {
          const m = ethBal > HEADROOM ? ethBal - HEADROOM : 0n;
          setAmtEth(formatUnits(m, 18));
        }}
        data-test="collateral-amount"
      />
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        value={amtUsdc}
        onChange={e => setAmtUsdc(e.target.value)}
        pill="Max"
        onPill={() => setAmtUsdc(formatUnits(maxBorrow, 6))}
        data-test="borrow-amount"
      />
      <p className="fine">
        You can borrow up to <b>{formatUnits(maxBorrow, 6)} USDC</b> against this ETH
      </p>

      {problem && <p className="err">{problem}</p>}

      <Go onClick={borrow} busy={busy} disabled={!!problem} data-test="borrow">
        Borrow
      </Go>
      <White onClick={repayAll} data-test="repay-all">
        Repay all
      </White>
      <White onClick={withdrawAll} data-test="withdraw-all">
        Take back all
      </White>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

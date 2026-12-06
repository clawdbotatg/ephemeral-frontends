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
import { errText, send, useClient, type Call } from "./tx";

const BASE = 8453;
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WETH: Address = "0x4200000000000000000000000000000000000006";
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AWETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7";
const DEBT_USDC: Address = "0x59dca05b6c26dbd64b5381374aAaC5CD05644C28";
const ORACLE: Address = "0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156";

// eth wei × ETH price (8 decimals) / 1.25e20 = USDC base units (6 decimals) at 80% LTV.
const MAX_BORROW_DIVISOR = 125_000_000_000_000_000_000n;

const wethAbi = [
  {
    type: "function",
    name: "deposit",
    stateMutability: "payable",
    inputs: [],
    outputs: [],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [{ name: "amount", type: "uint256" }],
    outputs: [],
  },
] as const;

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
    outputs: [],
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
    outputs: [],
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

const oracleAbi = [
  {
    type: "function",
    name: "getAssetPrice",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

function parseAmount(value: string, decimals: number): bigint {
  try {
    return parseUnits(value, decimals);
  } catch {
    return 0n;
  }
}

export default function App() {
  return (
    <Gate title="Borrow USDC against ETH">
      {({ address, chainId }) =>
        chainId === BASE ? <Main safe={address} /> : <Only app="Borrow USDC against ETH" nets={[BASE]} />
      }
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();

  const eth = useBalance({ address: safe });
  const usdcBal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const aWeth = useReadContract({
    address: AWETH,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const debtRead = useReadContract({
    address: DEBT_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const accountRead = useReadContract({
    address: POOL,
    abi: poolAbi,
    functionName: "getUserAccountData",
    args: [safe],
  });
  const priceRead = useReadContract({
    address: ORACLE,
    abi: oracleAbi,
    functionName: "getAssetPrice",
    args: [WETH],
  });

  const [collateralInput, setCollateralInput] = useState("");
  const [borrowInput, setBorrowInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const ethValue = eth.data?.value ?? 0n;
  const haveUsdc = usdcBal.data ?? 0n;
  const collateral = aWeth.data ?? 0n;
  const debt = debtRead.data ?? 0n;
  const ethPrice = priceRead.data ?? 0n;
  const priceReady = priceRead.data !== undefined;
  const accountData = accountRead.data ?? [0n, 0n, 0n, 0n, 0n, 0n];
  const health = accountData[5] ?? 0n;

  const collateralWei = parseAmount(collateralInput, 18);
  const borrowWanted = parseAmount(borrowInput, 6);
  const maxBorrow = priceReady && collateralWei > 0n ? (collateralWei * ethPrice) / MAX_BORROW_DIVISOR : 0n;

  const collateralProblem = !collateralInput
    ? "Enter ETH to put up."
    : collateralWei <= 0n
      ? "Enter an amount."
      : collateralWei > ethValue
        ? "Not enough ETH."
        : null;

  const borrowProblem = !borrowInput
    ? "Enter USDC to borrow."
    : borrowWanted <= 0n
      ? "Enter an amount."
      : !priceReady
        ? "Loading ETH price."
        : borrowWanted > maxBorrow
          ? `Too much. Max ${formatUnits(maxBorrow, 6)} USDC.`
          : null;

  const borrowBlocked = !!collateralProblem || !!borrowProblem;

  const repayNeed = debt + debt / 1000n + 1n;
  const repayProblem =
    debt === 0n ? "No debt to repay." : haveUsdc < repayNeed ? "Not enough USDC for the debt and interest." : null;

  const withdrawProblem =
    collateral === 0n ? "No ETH to take back." : debt > 0n ? "Repay the debt first." : null;

  async function refetchAll() {
    await Promise.allSettled([
      eth.refetch(),
      usdcBal.refetch(),
      aWeth.refetch(),
      debtRead.refetch(),
      accountRead.refetch(),
      priceRead.refetch(),
    ]);
  }

  async function borrow() {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      if (collateralProblem || borrowProblem) {
        setMsg({ ok: false, text: collateralProblem ?? borrowProblem ?? "Cannot borrow." });
        return;
      }

      const calls: Call[] = [
        {
          to: WETH,
          data: encodeFunctionData({ abi: wethAbi, functionName: "deposit", args: [] }),
          value: collateralWei,
        },
        {
          to: WETH,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, collateralWei] }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "supply",
            args: [WETH, collateralWei, safe, 0],
          }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "borrow",
            args: [USDC, borrowWanted, 2n, 0, safe],
          }),
        },
      ];

      await send(calls);
      setMsg({ ok: true, text: `Put up ${collateralInput} ETH and borrowed ${borrowInput} USDC.` });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
      await refetchAll();
    }
  }

  async function repayAll() {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      if (debt === 0n) {
        setMsg({ ok: false, text: "No debt to repay." });
        return;
      }

      const owed: bigint = await client.readContract({
        address: DEBT_USDC,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [safe],
      });
      if (owed === 0n) {
        setMsg({ ok: false, text: "No debt to repay." });
        return;
      }

      const have: bigint = await client.readContract({
        address: USDC,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [safe],
      });
      const need = owed + owed / 1000n + 1n;
      if (have < need) {
        setMsg({ ok: false, text: "Not enough USDC for the debt and interest." });
        return;
      }

      const calls: Call[] = [
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, need] }),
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
      ];

      await send(calls);
      setMsg({ ok: true, text: "Repaid all USDC debt." });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
      await refetchAll();
    }
  }

  async function withdrawAll() {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      if (debt > 0n) {
        setMsg({ ok: false, text: "Repay the debt first." });
        return;
      }

      const shares: bigint = await client.readContract({
        address: AWETH,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [safe],
      });
      if (shares === 0n) {
        setMsg({ ok: false, text: "No ETH to take back." });
        return;
      }

      const calls: Call[] = [
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "withdraw",
            args: [WETH, maxUint256, safe],
          }),
        },
        {
          to: WETH,
          data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [shares] }),
        },
      ];

      await send(calls);
      setMsg({ ok: true, text: "Took back all ETH." });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
      await refetchAll();
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        ETH balance <b>{formatUnits(ethValue, 18)} ETH</b> · USDC balance <b>{formatUnits(haveUsdc, 6)} USDC</b> · ETH
        price <b>{priceReady ? formatUnits(ethPrice, 8) : "…"} USD</b>
      </p>

      <p className="big">
        <b data-test="collateral">{formatUnits(collateral, 18)} ETH</b> put up
      </p>
      <p className="big">
        <b data-test="debt">{formatUnits(debt, 6)} USDC</b> owed
      </p>
      <p className="big">
        <b data-test="health">{debt === 0n ? "—" : formatUnits(health, 18)}</b> health factor
      </p>

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={collateralInput}
        onChange={(e) => setCollateralInput(e.target.value)}
        pill="Max"
        pillOff={ethValue === 0n}
        onPill={() => setCollateralInput(formatUnits(ethValue, 18))}
        data-test="collateral-amount"
      />
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        value={borrowInput}
        onChange={(e) => setBorrowInput(e.target.value)}
        data-test="borrow-amount"
      />

      {(collateralInput || borrowInput) && (collateralProblem || borrowProblem) && (
        <p className="fine">{collateralProblem ?? borrowProblem}</p>
      )}
      {debt > 0n && repayProblem && <p className="fine">{repayProblem}</p>}
      {collateral > 0n && debt > 0n && withdrawProblem && <p className="fine">{withdrawProblem}</p>}

      <Go onClick={borrow} busy={busy} disabled={busy || borrowBlocked} data-test="borrow">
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

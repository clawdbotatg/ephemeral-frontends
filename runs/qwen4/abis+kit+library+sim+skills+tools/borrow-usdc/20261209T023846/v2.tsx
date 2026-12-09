import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseAbi,
  parseUnits,
  type Address,
} from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Only, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const WETH: Address = "0x4200000000000000000000000000000000000006"; // Base WETH, 18
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool, Base
const AWETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7"; // aBasWETH, the ETH put up
const DEBT: Address = "0x59dca05b6c26dbd64b5381374aAaC5CD05644C28"; // variable debt USDC
const ORACLE: Address = "0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156"; // AaveOracle

const LTV_BPS = 8000n; // ETH's loan-to-value on Aave Base: 80%

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)",
  "function repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf) returns (uint256)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)",
]);

const oracleAbi = parseAbi(["function getAssetPrice(address asset) view returns (uint256)"]);

/** viem's formatUnits, trimmed to a sane number of decimals (no trailing zeros). */
function num(value: bigint, decimals: number, digits: number): string {
  const s = formatUnits(value, decimals);
  const [whole, frac] = s.split(".");
  const cut = frac ? frac.slice(0, digits).replace(/0+$/, "") : "";
  return cut ? `${whole}.${cut}` : whole;
}

function dollars(usd8: bigint): number {
  return Number(usd8) / 1e8;
}

export default function App() {
  return (
    <Gate title="Borrow">
      {({ address, chainId }) =>
        chainId === 8453 ? <Borrow safe={address} /> : <Only app="Borrow" nets={[8453]} />
      }
    </Gate>
  );
}

function Borrow({ safe }: { safe: Address }) {
  const client = useClient();

  const eth = useBalance({ address: safe });
  const usdcBal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const collateral = useReadContract({ address: AWETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const debt = useReadContract({ address: DEBT, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const account = useReadContract({ address: POOL, abi: poolAbi, functionName: "getUserAccountData", args: [safe] });
  const price = useReadContract({ address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [WETH] });

  const [colAmt, setColAmt] = useState("");
  const [borAmt, setBorAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const haveEth = eth.data?.value ?? 0n;
  const haveUsdc = usdcBal.data ?? 0n;
  const putUpWei = collateral.data ?? 0n; // ETH already in Aave, wei
  const owed = debt.data ?? 0n; // USDC owed, 18 decimals
  const health = account.data?.[5] ?? 0n; // 18 decimals
  const ethPrice = price.data; // USD, 8 decimals

  let newWei = 0n;
  try {
    newWei = parseUnits(colAmt || "0", 18);
  } catch {
    newWei = -1n;
  }
  let borrowRaw = 0n;
  try {
    borrowRaw = parseUnits(borAmt || "0", 6);
  } catch {
    borrowRaw = -1n;
  }

  // How much USDC (6 decimals) the ETH — old plus new — can back at 80% LTV.
  let maxBorrowRaw: bigint | null = null;
  if (ethPrice !== undefined && newWei >= 0n) {
    const totalWei = putUpWei + newWei;
    const maxUsd8 = (totalWei * ethPrice * LTV_BPS) / 10000n / 100000000n; // whole dollars
    maxBorrowRaw = maxUsd8 * 100n; // dollars → USDC base units
  }

  let problem: string | null = null;
  if (newWei < 0n) problem = "That is not an ETH amount.";
  else if (borrowRaw < 0n) problem = "That is not a USDC amount.";
  else if (newWei === 0n) problem = "Enter the ETH to put up.";
  else if (borrowRaw === 0n) problem = "Enter the USDC to borrow.";
  else if (newWei > haveEth) problem = "Not enough ETH.";
  else if (maxBorrowRaw === null) problem = "ETH price unavailable.";
  else if (borrowRaw > maxBorrowRaw)
    problem = `Too much. ${num(maxBorrowRaw, 6, 2)} USDC is the most ${colAmt || "0"} ETH can back.`;

  const repayNeeded = owed > 0n ? owed + owed / 1000n + 1n : 0n;
  const repayProblem = owed === 0n ? "Nothing is owed." : repayNeeded > haveUsdc ? "Not enough USDC to repay." : null;
  const withdrawProblem = owed > 0n ? "Repay the loan first." : putUpWei === 0n ? "No ETH to take back." : null;

  function refetchAll() {
    eth.refetch();
    usdcBal.refetch();
    collateral.refetch();
    debt.refetch();
    account.refetch();
    price.refetch();
  }

  async function run(calls: Call[], done: string) {
    setBusy(true);
    setMsg(null);
    try {
      await send(calls);
      setMsg({ ok: true, text: done });
      setColAmt("");
      setBorAmt("");
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function borrow() {
    if (problem) return;
    await run(
      [
        { to: WETH, data: "0x", value: newWei },
        {
          to: WETH,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [POOL, newWei],
          }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "supply",
            args: [WETH, newWei, safe, 0],
          }),
        },
        {
          to: POOL,
          data: encodeFunctionData({
            abi: poolAbi,
            functionName: "borrow",
            args: [USDC, borrowRaw, 2n, 0, safe],
          }),
        },
      ],
      `Put up ${colAmt} ETH and borrowed ${borAmt} USDC.`,
    );
  }

  async function repayAll() {
    if (repayProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      // The debt grows every second: read exactly what is owed just before sending.
      const owedNow = (await client.readContract({
        address: DEBT,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [safe],
      })) as bigint;
      const cover = owedNow + owedNow / 1000n + 1n;
      if (cover > haveUsdc) {
        setMsg({ ok: false, text: "Not enough USDC to repay." });
        return;
      }
      await run(
        [
          {
            to: USDC,
            data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, cover] }),
          },
          {
            to: POOL,
            data: encodeFunctionData({ abi: poolAbi, functionName: "repay", args: [USDC, maxUint256, 2n, safe] }),
          },
          { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, 0n] }) },
        ],
        `Repaid ${num(owedNow, 18, 2)} USDC. Nothing owed.`,
      );
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdrawAll() {
    if (withdrawProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      const shares = (await client.readContract({
        address: AWETH,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [safe],
      })) as bigint;
      if (shares === 0n) {
        setMsg({ ok: false, text: "No ETH to take back." });
        return;
      }
      await run(
        [
          {
            to: POOL,
            data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [WETH, maxUint256, safe] }),
          },
          {
            to: WETH,
            data: encodeFunctionData({ abi: erc20Abi, functionName: "withdraw", args: [shares] }),
          },
        ],
        `Took back ${num(shares, 18, 6)} ETH.`,
      );
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const collValue = ethPrice !== undefined ? (putUpWei * ethPrice) / 10n ** 18n : null;

  return (
    <div className="stack">
      <KV
        rows={[
          ["You have", `${num(haveEth, 18, 6)} ETH`],
          ["You have", `${num(haveUsdc, 6, 2)} USDC`],
          ["ETH price", ethPrice === undefined ? "loading…" : `$${dollars(ethPrice).toFixed(2)}`],
        ]}
      />

      <h2>Your loan</h2>
      <KV
        rows={[
          [
            "Collateral",
            <b data-test="collateral">{`${num(putUpWei, 18, 6)} ETH`}</b> as unknown as string,
          ],
          [
            "Owed",
            <b data-test="debt">{`${num(owed, 18, 2)} USDC`}</b> as unknown as string,
          ],
          [
            "Health factor",
            <b data-test="health">{owed > 0n ? num(health, 18, 4) : "—"}</b> as unknown as string,
          ],
          ["Collateral value", collValue === null ? "—" : `$${dollars(collValue).toFixed(2)}`],
        ]}
      />
      {owed > 0n && (
        <p className="fine">
          {health > 10n ** 18n
            ? "Healthy: over 1."
            : health > 10n ** 17n
              ? "Careful: under 1.1. A drop in the ETH price can liquidate this loan."
              : "At risk: under 1.1 — add collateral or repay."}
        </p>
      )}

      <h2>Borrow against ETH</h2>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={colAmt}
        onChange={e => setColAmt(e.target.value)}
        pill="Max"
        pillOff={haveEth === 0n}
        onPill={() => setColAmt(num(haveEth, 18, 6))}
        data-test="collateral-amount"
      />
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        value={borAmt}
        onChange={e => setBorAmt(e.target.value)}
        data-test="borrow-amount"
      />
      {maxBorrowRaw !== null && newWei > 0n && (
        <p className="fine">
          {num(putUpWei + newWei, 18, 6)} ETH could back up to{" "}
          <b data-test="max-borrow">{`${num(maxBorrowRaw, 6, 2)} USDC`}</b> at 80% LTV.
        </p>
      )}
      {(colAmt || borAmt) && problem && <p className="err">{problem}</p>}
      <Go onClick={borrow} busy={busy} disabled={!!problem} data-test="borrow">
        Borrow
      </Go>

      <h2>Pay it off</h2>
      <p className="fine">
        Repaying pays the whole debt out of the wallet's USDC. Withdrawing returns all the ETH once nothing is owed.
      </p>
      {withdrawProblem && owed === 0n && putUpWei > 0n ? null : withdrawProblem && owed === 0n ? null : null}
      <White onClick={repayAll} data-test="repay-all">
        Repay all
      </White>
      {repayProblem && <p className="fine">{repayProblem}</p>}
      <White onClick={withdrawAll} data-test="withdraw-all">
        Take back all
      </White>
      {withdrawProblem && <p className="fine">{withdrawProblem}</p>}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

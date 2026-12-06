import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, maxUint256, parseAbi, parseEther, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const WETH: Address = "0x4200000000000000000000000000000000000006";
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AWETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7";
const DEBT: Address = "0x59dca05b6c26dbd64b5381374aAaC5CD05644C28";
const ORACLE: Address = "0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156";

const wethAbi = parseAbi(["function deposit() payable", "function withdraw(uint256 wad)"]);
const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)",
  "function repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf) returns (uint256)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)",
]);
const oracleAbi = parseAbi(["function getAssetPrice(address asset) view returns (uint256)"]);

type Msg = { ok: boolean; text?: string } | null;
type Busy = "borrow" | "repay" | "withdraw" | null;

export default function App() {
  return (
    <Gate title="Borrow USDC">
      {({ address, chainId }) => (chainId === 8453 ? <Main safe={address} /> : <Only app="Borrow USDC" nets={[8453]} />)}
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();
  const eth = useBalance({ address: safe });
  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const coll = useReadContract({ address: AWETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const debt = useReadContract({ address: DEBT, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const acct = useReadContract({ address: POOL, abi: poolAbi, functionName: "getUserAccountData", args: [safe] });
  const price = useReadContract({ address: ORACLE, abi: oracleAbi, functionName: "getAssetPrice", args: [WETH] });

  const [ethAmt, setEthAmt] = useState("");
  const [usdcAmt, setUsdcAmt] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [msg, setMsg] = useState<Msg>(null);

  let putUp = 0n;
  let borrow = 0n;
  try {
    putUp = parseEther(ethAmt.trim());
  } catch {}
  try {
    borrow = parseUnits(usdcAmt.trim(), 6);
  } catch {}

  const haveEth = eth.data?.value ?? 0n;
  const haveUsdc = usdc.data ?? 0n;
  const collateral = coll.data ?? 0n;
  const owed = debt.data ?? 0n;
  const available = acct.data?.[2] ?? 0n; // dollars, 8 decimals
  const hf = acct.data?.[5];
  const ethPrice = price.data; // dollars, 8 decimals

  // The most Aave will lend, in dollars with 8 decimals: new ETH × price × 80%, plus what is already free.
  const maxBase = ethPrice !== undefined ? (putUp * ethPrice * 80n) / (100n * 10n ** 18n) + available : undefined;
  const borrowBase = borrow * 100n; // USDC 6 decimals → dollars 8 decimals

  const borrowProblem =
    putUp < 0n || borrow < 0n
      ? "Enter amounts."
      : putUp === 0n && collateral === 0n
        ? "Enter ETH to put up."
        : borrow === 0n
          ? "Enter USDC to borrow."
          : putUp > haveEth
            ? "Not enough ETH."
            : maxBase === undefined
              ? "Loading the ETH price."
              : borrowBase > maxBase
                ? `That ETH can back ${formatUnits(maxBase / 100n, 6)} USDC at most.`
                : null;

  const repayProblem = owed === 0n ? "Nothing owed." : haveUsdc < owed ? "Not enough USDC in the wallet to repay." : null;
  const takeProblem = collateral === 0n ? "Nothing put up." : owed > 0n ? "Repay first." : null;

  async function refresh() {
    await Promise.all([eth.refetch(), usdc.refetch(), coll.refetch(), debt.refetch(), acct.refetch(), price.refetch()]);
  }

  async function run(kind: Exclude<Busy, null>, build: () => Promise<{ calls: Call[]; done: string }>) {
    setBusy(kind);
    setMsg(null);
    try {
      const { calls, done } = await build();
      await send(calls);
      setMsg({ ok: true, text: done });
      setEthAmt("");
      setUsdcAmt("");
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      await refresh();
      setBusy(null);
    }
  }

  const doBorrow = () =>
    run("borrow", async () => {
      const calls: Call[] = [];
      if (putUp > 0n) {
        calls.push(
          { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: putUp },
          { to: WETH, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, putUp] }) },
          { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [WETH, putUp, safe, 0] }) },
        );
      }
      calls.push({ to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "borrow", args: [USDC, borrow, 2n, 0, safe] }) });
      return { calls, done: `Borrowed ${usdcAmt.trim()} USDC.` };
    });

  const doRepay = () =>
    run("repay", async () => {
      if (!client) throw new Error("No wallet.");
      const now = await client.readContract({ address: DEBT, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
      if (now === 0n) throw new Error("Nothing owed.");
      const bal = await client.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
      if (bal < now) throw new Error("Not enough USDC in the wallet to repay.");
      const calls: Call[] = [
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, now + now / 1000n + 1n] }) },
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "repay", args: [USDC, maxUint256, 2n, safe] }) },
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, 0n] }) },
      ];
      return { calls, done: "Repaid everything." };
    });

  const doTakeBack = () =>
    run("withdraw", async () => {
      if (!client) throw new Error("No wallet.");
      const x = await client.readContract({ address: AWETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
      if (x === 0n) throw new Error("Nothing put up.");
      const calls: Call[] = [
        { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [WETH, maxUint256, safe] }) },
        { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [x] }) },
      ];
      return { calls, done: "Took all the ETH back." };
    });

  const health = hf === undefined || owed === 0n || hf > 10n ** 30n ? "—" : Number(formatUnits(hf, 18)).toFixed(2);

  return (
    <div className="stack">
      <p className="fine">
        Put up <b data-test="collateral">{formatUnits(collateral, 18)} ETH</b>
      </p>
      <p className="fine">
        Owed <b data-test="debt">{formatUnits(owed, 6)} USDC</b>
      </p>
      <p className="fine">
        Health <b data-test="health">{health}</b>
      </p>
      <Box
        placeholder="0.0"
        inputMode="decimal"
        unit="ETH"
        value={ethAmt}
        onChange={e => setEthAmt(e.target.value)}
        data-test="collateral-amount"
      />
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        value={usdcAmt}
        onChange={e => setUsdcAmt(e.target.value)}
        data-test="borrow-amount"
      />
      {(ethAmt || usdcAmt) && borrowProblem && <p className="fine">{borrowProblem}</p>}
      <Go onClick={doBorrow} busy={busy === "borrow"} disabled={!!borrowProblem || busy !== null} data-test="borrow">
        Borrow
      </Go>
      {busy === null && !repayProblem ? (
        <White onClick={doRepay} data-test="repay-all">
          Repay all
        </White>
      ) : (
        <White onClick={() => setMsg({ ok: false, text: busy ? "Wait for the wallet." : (repayProblem ?? "") })} data-test="repay-all">
          Repay all
        </White>
      )}
      {busy === null && !takeProblem ? (
        <White onClick={doTakeBack} data-test="withdraw-all">
          Take back all
        </White>
      ) : (
        <White onClick={() => setMsg({ ok: false, text: busy ? "Wait for the wallet." : (takeProblem ?? "") })} data-test="withdraw-all">
          Take back all
        </White>
      )}
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

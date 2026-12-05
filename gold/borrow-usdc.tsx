import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, maxUint256, parseAbi, parseEther, parseUnits, type Address } from "viem";
import { useBalance, useReadContract, useReadContracts } from "wagmi";
import { Box, Gate, Go, KV, Only, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // 6 decimals
const WETH: Address = "0x4200000000000000000000000000000000000006";
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AWETH: Address = "0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7";
const DEBT: Address = "0x59dca05b6c26dbd64b5381374aAaC5CD05644C28";

const poolAbi = parseAbi([
  "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)",
  "function repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf) returns (uint256)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)",
  "function getConfiguration(address asset) view returns (uint256 data)",
  "function ADDRESSES_PROVIDER() view returns (address)",
]);
const providerAbi = parseAbi(["function getPriceOracle() view returns (address)"]);
const oracleAbi = parseAbi(["function getAssetPrice(address asset) view returns (uint256)"]); // dollars, 8 decimals
const wethAbi = parseAbi(["function deposit() payable", "function withdraw(uint256 wad)"]);

type Kind = "borrow" | "repay" | "withdraw";

/** A bigint with `dec` decimals → text cut (not rounded) to `show` places. */
const cut = (v: bigint, dec: number, show: number) => {
  const s = formatUnits(v - (v % 10n ** BigInt(dec - show)), dec);
  return s;
};

export default function App() {
  return <Gate title="Borrow USDC">{({ address, chainId }) => (chainId === 8453 ? <Borrow safe={address} /> : <Only app="Borrow USDC" nets={[8453]} />)}</Gate>;
}

function Borrow({ safe }: { safe: Address }) {
  const client = useClient();
  const eth = useBalance({ address: safe });
  const r = useReadContracts({
    allowFailure: false,
    contracts: [
      { address: AWETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] },
      { address: DEBT, abi: erc20Abi, functionName: "balanceOf", args: [safe] },
      { address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] },
      { address: POOL, abi: poolAbi, functionName: "getUserAccountData", args: [safe] },
      { address: POOL, abi: poolAbi, functionName: "getConfiguration", args: [WETH] },
    ],
  });
  // Aave's own price feed, found from the pool: what 1 ETH and 1 USDC are worth in dollars (8 decimals).
  const provider = useReadContract({ address: POOL, abi: poolAbi, functionName: "ADDRESSES_PROVIDER" });
  const oracle = useReadContract({ address: provider.data, abi: providerAbi, functionName: "getPriceOracle", query: { enabled: !!provider.data } });
  const prices = useReadContracts({
    allowFailure: false,
    contracts: [
      { address: oracle.data, abi: oracleAbi, functionName: "getAssetPrice", args: [WETH] },
      { address: oracle.data, abi: oracleAbi, functionName: "getAssetPrice", args: [USDC] },
    ],
    query: { enabled: !!oracle.data },
  });

  const [ethAmt, setEthAmt] = useState("");
  const [usdcAmt, setUsdcAmt] = useState("");
  const [busy, setBusy] = useState<Kind | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let putUp = 0n;
  let want = 0n;
  let bad = false;
  try {
    if (ethAmt.trim()) putUp = parseEther(ethAmt.trim());
    if (usdcAmt.trim()) want = parseUnits(usdcAmt.trim(), 6);
  } catch {
    bad = true;
  }

  const haveEth = eth.data?.value ?? 0n;
  const collateral = r.data?.[0] ?? 0n;
  const debt = r.data?.[1] ?? 0n;
  const acct = r.data?.[3];
  const ltv = (r.data?.[4] ?? 0n) & 0xffffn; // the first 16 bits: 8000 = 80%
  const ethUsd = prices.data?.[0];
  const usdcUsd = prices.data?.[1];
  const ready = !!r.data && !!eth.data && ethUsd !== undefined && usdcUsd !== undefined && usdcUsd > 0n;

  // What the ETH can back, in USDC (6 decimals): what Aave already allows + the new ETH at its loan-to-value.
  const roomUsd = (acct?.[2] ?? 0n) + (putUp * (ethUsd ?? 0n) * ltv) / 10_000n / 10n ** 18n;
  const room = usdcUsd ? (roomUsd * 1_000_000n) / usdcUsd : 0n;

  const problem = bad
    ? "Enter numbers."
    : putUp < 0n || want < 0n || (putUp === 0n && want === 0n)
      ? "Enter an amount."
      : !ready
        ? "Loading…"
        : putUp > haveEth
          ? "Not enough ETH."
          : want > room
            ? `That ETH backs ${cut(room, 6, 2)} USDC at most.`
            : null;

  const refresh = () => Promise.all([eth.refetch(), r.refetch(), prices.refetch()]);

  async function run(kind: Kind, build: () => Promise<{ calls: Call[]; done: string }>) {
    setBusy(kind);
    setMsg(null);
    try {
      const { calls, done } = await build();
      await send(calls);
      setMsg({ ok: true, text: done });
      if (kind === "borrow") {
        setEthAmt("");
        setUsdcAmt("");
      }
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      await refresh().catch(() => {});
      setBusy(null);
    }
  }

  const borrow = () =>
    run("borrow", async () => {
      const calls: Call[] = [];
      if (putUp > 0n)
        calls.push(
          { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }), value: putUp },
          { to: WETH, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, putUp] }) },
          { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [WETH, putUp, safe, 0] }) },
        );
      if (want > 0n) calls.push({ to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "borrow", args: [USDC, want, 2n, 0, safe] }) });
      return { calls, done: [putUp > 0n && `Put up ${ethAmt.trim()} ETH`, want > 0n && `borrowed ${usdcAmt.trim()} USDC`].filter(Boolean).join(", ") + "." };
    });

  const repayAll = () =>
    run("repay", async () => {
      // Read again now: the debt grows each second and the wallet's USDC may have changed since the page loaded.
      const [owed, have] = await Promise.all([
        client.readContract({ address: DEBT, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
        client.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
      ]);
      if (owed === 0n) throw new Error("Nothing is owed.");
      const cap = owed + owed / 1000n + 1n; // a little more, for the interest until it lands; repay takes only what is owed
      if (have < cap) throw new Error(`Not enough USDC. You owe ${cut(owed, 6, 6)} and have ${cut(have, 6, 6)}.`);
      return {
        calls: [
          { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, cap] }) },
          { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "repay", args: [USDC, maxUint256, 2n, safe] }) },
          { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, 0n] }) },
        ],
        done: "Repaid everything.",
      };
    });

  const withdrawAll = () =>
    run("withdraw", async () => {
      const [owed, put] = await Promise.all([
        client.readContract({ address: DEBT, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
        client.readContract({ address: AWETH, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
      ]);
      if (owed > 0n) throw new Error("Repay first.");
      if (put === 0n) throw new Error("Nothing is put up.");
      // Aave hands back WETH (a hair more than `put` by the time it lands); turn what we know of into ETH.
      return {
        calls: [
          { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [WETH, maxUint256, safe] }) },
          { to: WETH, data: encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [put] }) },
        ],
        done: "Your ETH is back.",
      };
    });

  const health = acct && debt > 0n ? (Number(acct[5] / 10n ** 14n) / 10_000).toFixed(2) : "—";

  return (
    <div className="stack">
      <KV
        rows={[
          ["Put up", <span data-test="collateral">{cut(collateral, 18, 6)} ETH</span>],
          ["Owed", <span data-test="debt">{cut(debt, 6, 6)} USDC</span>],
          ["Health factor", <span data-test="health">{health}</span>],
        ]}
      />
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
      {(ethAmt || usdcAmt) && problem && <p className="fine">{problem}</p>}
      <Go onClick={borrow} busy={busy === "borrow"} disabled={!!busy || !!problem} data-test="borrow">
        Borrow
      </Go>
      <White onClick={repayAll} disabled={!!busy || debt === 0n} data-test="repay-all">
        Repay all
      </White>
      <White onClick={withdrawAll} disabled={!!busy || collateral === 0n || debt > 0n} data-test="withdraw-all">
        Take back all
      </White>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

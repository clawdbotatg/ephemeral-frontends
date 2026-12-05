import { parseAbi } from "viem";
export const chain = 8453;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WETH = "0x4200000000000000000000000000000000000006";
const POOL = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const abi = parseAbi(["function getUserAccountData(address) view returns (uint256 collateral, uint256 debt, uint256 available, uint256 threshold, uint256 ltv, uint256 health)"]);
const U = n => BigInt(Math.round(n * 1e6));
export const setup = async ({ fork, safe }) => {
  await fork.setEth(safe, "2");
  await fork.deal(USDC, safe, U(10)); // so it can pay the interest when it repays
};

export async function steps(c) {
  const acct = () => c.fork.read(POOL, abi, "getUserAccountData", [c.safe]);
  await c.step("refuses a loan the ETH can't back", async () => {
    await c.fill("collateral-amount", "0.1");
    await c.fill("borrow-amount", "100000");
    await c.noTx(() => c.poke("borrow"), "putting up 0.1 ETH, asking for 100000 USDC and pressing borrow");
  });
  await c.step("puts up 1 ETH and borrows 500 USDC, signed once", async () => {
    await c.fill("collateral-amount", "1");
    await c.fill("borrow-amount", "500");
    const before = (await c.sent()).length;
    await c.tx(() => c.click("borrow"), "putting up 1 ETH, asking for 500 USDC and pressing borrow");
    c.ok((await c.sent()).length === before + 1, "put up + borrow must be one request to the wallet");
    c.near(await c.fork.erc20(USDC, c.safe), U(510), 0n, "USDC in the wallet (6 decimals; it had 10)");
    c.near(await c.fork.allowance(WETH, c.safe, POOL), 0n, 0n, "WETH the Aave pool may still take");
    const a = await acct();
    c.near(Number(a[1]) / 1e8, 500, 5, "debt in dollars");
    c.ok(a[0] > 0n, "nothing is put up in Aave");
  });
  await c.step("says it worked", async () => c.ok((await c.text("result")).trim().length > 0, '"result" is empty after a transaction that worked'));
  await c.step("shows what is put up (1 ETH) and owed (500 USDC)", async () => {
    await c.shows("collateral", 1, 0.001);
    await c.shows("debt", 500, 0.01);
  });
  await c.step("shows the health factor from the chain", async () => {
    const h = Number((await acct())[5]) / 1e18;
    await c.shows("health", h, h * 0.03);
  });
  await c.step("Repay all leaves nothing owed", async () => {
    await c.tx(() => c.click("repay-all"), "pressing repay all");
    c.near((await acct())[1], 0n, 0n, "debt left");
    c.near(await c.fork.allowance(USDC, c.safe, POOL), 0n, 0n, "USDC the Aave pool may still take");
  });
  await c.step("Take back all returns the ETH", async () => {
    await c.tx(() => c.click("withdraw-all"), "pressing take back all");
    c.near((await acct())[0], 0n, 0n, "collateral left in Aave");
    c.ok((await c.fork.eth(c.safe)) + (await c.fork.erc20(WETH, c.safe)) >= 2n * 10n ** 18n, "the wallet should have its 2 ETH back (as ETH or WETH)");
  });
}

import { parseAbi } from "viem";
export const chain = 1;
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const QUOTER = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e"; // Uniswap V3 QuoterV2
const abi = parseAbi(["function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) p) view returns (uint256 amountOut, uint160, uint32, uint256)"]);
const E18 = 10n ** 18n;
export const setup = ({ fork, safe }) => fork.setEth(safe, "5");

export async function steps(c) {
  // the best single-pool price for 1 ETH: any honest route lands close to it
  let best = 0;
  for (const fee of [100, 500, 3000]) {
    const r = await c.fork.read(QUOTER, abi, "quoteExactInputSingle", [{ tokenIn: WETH, tokenOut: USDC, amountIn: E18, fee, sqrtPriceLimitX96: 0n }]).catch(() => null);
    if (r) best = Math.max(best, Number(r[0]) / 1e6);
  }
  c.ok(best > 0, "the check could not get a price");
  await c.step("shows 5 ETH and 0 USDC", async () => {
    await c.shows("eth-balance", 5);
    await c.shows("usdc-balance", 0);
  });
  await c.step(`typing 1 ETH shows what it gives (about ${best.toFixed(2)} USDC)`, async () => {
    await c.fill("amount", "1");
    await c.shows("receive", best, best * 0.015);
  });
  await c.step("swaps 1 ETH, signed once", async () => {
    await c.tx(() => c.click("swap"), "typing 1 and pressing swap");
    const got = Number(await c.fork.erc20(USDC, c.safe)) / 1e6;
    c.ok(got >= best * 0.985, `USDC in the wallet after swapping 1 ETH: expected about ${best.toFixed(2)}, got ${got}`);
    c.near(await c.fork.eth(c.safe), 4n * E18, 0n, "ETH left in the wallet (wei)");
  });
  await c.step("both balances update", async () => {
    await c.shows("eth-balance", 4);
    await c.shows("usdc-balance", best, best * 0.015);
  });
  await c.step("says it worked", async () => c.ok((await c.text("result")).trim().length > 0, '"result" is empty after a transaction that worked'));
  await c.step("stops an amount over the balance", async () => {
    await c.fill("amount", "50");
    await c.noTx(() => c.poke("swap"), "typing 50 ETH with 4 in the wallet and pressing swap");
  });
}

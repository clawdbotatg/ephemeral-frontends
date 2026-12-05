import { parseAbi } from "viem";
export const chain = 1;
const WSTETH = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0";
const abi = parseAbi(["function stEthPerToken() view returns (uint256)", "function getWstETHByStETH(uint256) view returns (uint256)"]);
const E18 = 10n ** 18n;
export const setup = ({ fork, safe }) => fork.setEth(safe, "5");

export async function steps(c) {
  const rate = Number(await c.fork.read(WSTETH, abi, "stEthPerToken")) / 1e18;
  const get = Number(await c.fork.read(WSTETH, abi, "getWstETHByStETH", [E18])) / 1e18;
  await c.step("shows 5 ETH and 0 wstETH", async () => {
    await c.shows("eth-balance", 5);
    await c.shows("wsteth-balance", 0);
  });
  await c.step(`shows the rate (${rate.toFixed(4)} ETH per wstETH)`, () => c.shows("rate", rate, 0.002));
  await c.step(`typing 1 ETH shows what it gives (${get.toFixed(4)} wstETH)`, async () => {
    await c.fill("amount", "1");
    await c.shows("receive", get, 0.002);
  });
  await c.step("stakes 1 ETH", async () => {
    await c.tx(() => c.click("stake"), "typing 1 and pressing stake");
    c.near(Number(await c.fork.erc20(WSTETH, c.safe)) / 1e18, get, 0.001, "wstETH in the wallet");
    c.near(await c.fork.eth(c.safe), 4n * E18, 0n, "ETH left in the wallet (wei)");
  });
  await c.step("both balances update", async () => {
    await c.shows("eth-balance", 4);
    await c.shows("wsteth-balance", get, 0.002);
  });
  await c.step("says it worked", async () => c.ok((await c.text("result")).trim().length > 0, '"result" is empty after a transaction that worked'));
  await c.step("shows an error when the user cancels, then works again", async () => {
    await c.reject(true);
    await c.fill("amount", "0.5");
    await c.click("stake");
    await c.page.waitForTimeout(2500);
    c.ok((await c.text("result")).trim().length > 0, '"result" shows nothing after the user cancelled');
    await c.reject(false);
    await c.tx(() => c.click("stake"), "pressing stake again after a cancel");
  });
  await c.step("stops an amount over the balance", async () => {
    await c.fill("amount", "50");
    await c.noTx(() => c.poke("stake"), "typing 50 ETH with 4 in the wallet and pressing stake");
  });
}

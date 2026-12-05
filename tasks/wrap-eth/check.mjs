export const chain = 8453;
const WETH = "0x4200000000000000000000000000000000000006";
const E18 = 10n ** 18n;
export const setup = ({ fork, safe }) => fork.setEth(safe, "2");

export async function steps(c) {
  await c.step("shows 2 ETH and 0 WETH", async () => {
    await c.shows("eth-balance", 2);
    await c.shows("weth-balance", 0);
  });
  await c.step("wraps 1 ETH", async () => {
    await c.fill("amount", "1");
    await c.tx(() => c.click("wrap"), "typing 1 and pressing wrap");
    c.near(await c.fork.erc20(WETH, c.safe), E18, 0n, "WETH in the wallet (wei)");
  });
  await c.step("both balances update (1 and 1)", async () => {
    await c.shows("weth-balance", 1);
    await c.shows("eth-balance", 1);
  });
  await c.step("unwraps 0.4 WETH", async () => {
    await c.fill("amount", "0.4");
    await c.tx(() => c.click("unwrap"), "typing 0.4 and pressing unwrap");
    c.near(await c.fork.erc20(WETH, c.safe), (6n * E18) / 10n, 0n, "WETH in the wallet (wei)");
    c.near(await c.fork.eth(c.safe), (14n * E18) / 10n, 0n, "ETH in the wallet (wei)");
  });
  await c.step("both balances update (1.4 and 0.6)", async () => {
    await c.shows("weth-balance", 0.6);
    await c.shows("eth-balance", 1.4);
  });
  await c.step("stops unwrapping more than it holds", async () => {
    await c.fill("amount", "5");
    await c.noTx(() => c.poke("unwrap"), "typing 5 with 0.6 WETH in the wallet and pressing unwrap");
  });
}

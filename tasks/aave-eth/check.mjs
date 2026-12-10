export const chain = 1;
const AWETH = "0x4d5F47FA6A74757f35C14fD3a6Ef8E3C9BC514E8";
const E = n => BigInt(Math.round(n * 1e6)) * 10n ** 12n;
const eth = async c => Number(await c.fork.eth(c.safe)) / 1e18;
export const setup = ({ fork, safe }) => fork.setEth(safe, "5");

export async function steps(c) {
  await c.step("shows 5 ETH in the wallet and 0 in Aave", async () => {
    await c.shows("eth-balance", 5);
    await c.shows("position", 0);
  });
  await c.step("deposits 1 ETH, signed once", async () => {
    await c.fill("amount", "1");
    await c.tx(() => c.click("deposit"), "typing 1 and pressing deposit");
    c.near(Number(await c.fork.erc20(AWETH, c.safe)) / 1e18, 1, 0.0001, "ETH in Aave (aWETH)");
    c.near(await eth(c), 4, 0.0001, "ETH left in the wallet");
  });
  await c.step("both numbers update (4 and 1)", async () => {
    await c.shows("eth-balance", 4, 0.001);
    await c.shows("position", 1, 0.001);
  });
  await c.step("says it worked", async () => c.ok((await c.text("result")).trim().length > 0, '"result" is empty after a transaction that worked'));
  await c.step("withdraws 0.4 ETH, as ETH", async () => {
    await c.fill("amount", "0.4");
    await c.tx(() => c.click("withdraw"), "typing 0.4 and pressing withdraw");
    c.near(await eth(c), 4.4, 0.0001, "ETH in the wallet (it must come back as ETH, not WETH)");
  });
  await c.step("stops a deposit over the wallet's balance", async () => {
    await c.fill("amount", "50");
    await c.noTx(() => c.poke("deposit"), "typing 50 with 4.4 ETH in the wallet and pressing deposit");
  });
  await c.step("Max then withdraw leaves nothing in Aave", async () => {
    await c.click("max");
    await c.fork.call("evm_increaseTime", [86400]); // a day of interest: a typed number would now leave dust
    await c.fork.call("evm_mine");
    await c.tx(() => c.click("withdraw"), "pressing max and then withdraw");
    c.near(await c.fork.erc20(AWETH, c.safe), 0n, 0n, "aWETH left in the wallet");
    c.ok((await eth(c)) >= 4.9999, "the wallet should have its 5 ETH back, as ETH");
  });
  await c.step("the position shows 0", () => c.shows("position", 0));
}

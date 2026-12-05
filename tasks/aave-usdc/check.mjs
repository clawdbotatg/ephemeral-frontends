export const chain = 8453;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const POOL = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AUSDC = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB";
const U = n => BigInt(Math.round(n * 1e6));
export const setup = async ({ fork, safe }) => {
  await fork.setEth(safe, "1");
  await fork.deal(USDC, safe, U(1000));
};

export async function steps(c) {
  await c.step("shows 1000 USDC in the wallet and 0 in Aave", async () => {
    await c.shows("wallet-balance", 1000);
    await c.shows("position", 0);
  });
  await c.step("deposits 100 USDC, signed once", async () => {
    await c.fill("amount", "100");
    const tx = await c.tx(() => c.click("deposit"), "typing 100 and pressing deposit");
    c.near(await c.fork.erc20(AUSDC, c.safe), U(100), 5n, "USDC in Aave (6 decimals)");
    c.near(await c.fork.erc20(USDC, c.safe), U(900), 0n, "USDC left in the wallet (6 decimals)");
    c.ok(tx.txs.length >= 2, "the approve and the deposit must go to the wallet as one batch");
  });
  await c.step("leaves nothing approved", async () => c.near(await c.fork.allowance(USDC, c.safe, POOL), 0n, 0n, "USDC the Aave pool may still take"));
  await c.step("both numbers update (900 and 100)", async () => {
    await c.shows("wallet-balance", 900);
    await c.shows("position", 100);
  });
  await c.step("says it worked", async () => c.ok((await c.text("result")).trim().length > 0, '"result" is empty after a transaction that worked'));
  await c.step("withdraws 40 USDC", async () => {
    await c.fill("amount", "40");
    await c.tx(() => c.click("withdraw"), "typing 40 and pressing withdraw");
    c.near(await c.fork.erc20(USDC, c.safe), U(940), 0n, "USDC in the wallet (6 decimals)");
  });
  await c.step("stops a deposit over the wallet's balance", async () => {
    await c.fill("amount", "5000");
    await c.noTx(() => c.poke("deposit"), "typing 5000 with 940 USDC in the wallet and pressing deposit");
  });
  await c.step("Max then withdraw leaves nothing in Aave", async () => {
    await c.click("max");
    await c.fork.call("evm_increaseTime", [86400]); // a day of interest: a typed number would now leave dust
    await c.fork.call("evm_mine");
    await c.tx(() => c.click("withdraw"), "pressing max and then withdraw");
    c.near(await c.fork.erc20(AUSDC, c.safe), 0n, 0n, "USDC left in Aave (6 decimals)");
    c.ok((await c.fork.erc20(USDC, c.safe)) >= U(1000) - 2n, "the wallet should have its 1000 USDC back");
  });
  await c.step("the position shows 0", () => c.shows("position", 0));
}

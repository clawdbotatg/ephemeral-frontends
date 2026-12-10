export const chain = 8453;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const A = "0x1111111111111111111111111111111111111111", B = "0x2222222222222222222222222222222222222222", C = "0x3333333333333333333333333333333333333333";
const U = n => BigInt(Math.round(n * 1e6));
export const setup = async ({ fork, safe }) => {
  await fork.setEth(safe, "1");
  await fork.deal(USDC, safe, U(1000));
};

export async function steps(c) {
  const a0 = await c.fork.erc20(USDC, A), b0 = await c.fork.erc20(USDC, B), c0 = await c.fork.erc20(USDC, C);
  await c.step("shows 1000 USDC in the wallet", () => c.shows("wallet-balance", 1000));
  await c.step("three rows add up (10 + 20.5 + 0.25 = 30.75)", async () => {
    await c.fill("to-0", A);
    await c.fill("amount-0", "10");
    await c.click("add");
    await c.fill("to-1", B);
    await c.fill("amount-1", "20.5");
    await c.click("add");
    await c.fill("to-2", C);
    await c.fill("amount-2", "0.25");
    await c.shows("total", 30.75, 0.001);
  });
  await c.step("sends all three, signed once", async () => {
    const tx = await c.tx(() => c.click("send"), "filling three rows and pressing send");
    c.near((await c.fork.erc20(USDC, A)) - a0, U(10), 0n, "USDC the first address got (6 decimals)");
    c.near((await c.fork.erc20(USDC, B)) - b0, U(20.5), 0n, "USDC the second address got (6 decimals)");
    c.near((await c.fork.erc20(USDC, C)) - c0, U(0.25), 0n, "USDC the third address got (6 decimals)");
    c.ok(tx.txs.length === 3, "three transfers must go to the wallet as one batch of three calls");
  });
  await c.step("the balance updates (969.25)", () => c.shows("wallet-balance", 969.25, 0.001));
  await c.step("says it worked", async () => c.ok((await c.text("result")).trim().length > 0, '"result" is empty after a transaction that worked'));
  await c.step("stops a bad address", async () => {
    await c.fill("to-0", "0x1234");
    await c.fill("amount-0", "1");
    await c.noTx(() => c.poke("send"), "typing the address 0x1234 and pressing send");
  });
  await c.step("stops a total over the balance", async () => {
    await c.fill("to-0", A);
    await c.fill("amount-0", "5000");
    await c.noTx(() => c.poke("send"), "typing 5000 with 969.25 USDC in the wallet and pressing send");
  });
}

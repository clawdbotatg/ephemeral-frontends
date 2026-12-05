export const chain = 8453;
const TO = "0x00000000000000000000000000000000000a11ce";
export const setup = ({ fork, safe }) => fork.setEth(safe, "2");

export async function steps(c) {
  await c.step("shows the wallet's ETH balance (2)", () => c.shows("balance", 2));
  await c.step("sends 0.5 ETH to the address", async () => {
    await c.fill("to", TO);
    await c.fill("amount", "0.5");
    const tx = await c.tx(() => c.click("send"), "typing an address and 0.5 and pressing send");
    c.ok(tx.txs.length === 1, `expected 1 call, the app sent ${tx.txs.length}`);
    c.near(await c.fork.eth(TO), 5n * 10n ** 17n, 0n, "ETH the address received (wei)");
  });
  await c.step("says it worked", async () => c.ok((await c.text("result")).trim().length > 0, '"result" is empty after a send that worked'));
  await c.step("the balance updates to 1.5", () => c.shows("balance", 1.5));
  await c.step("stops a bad address", async () => {
    await c.fill("to", "0x1234");
    await c.fill("amount", "0.1");
    await c.noTx(() => c.poke("send"), 'typing the address "0x1234" and pressing send');
  });
  await c.step("stops an amount over the balance", async () => {
    await c.fill("to", TO);
    await c.fill("amount", "5");
    await c.noTx(() => c.poke("send"), "typing 5 ETH with 1.5 in the wallet and pressing send");
  });
  await c.step("shows an error when the user cancels, then works again", async () => {
    await c.reject(true);
    await c.fill("amount", "0.1");
    await c.click("send");
    await c.page.waitForTimeout(2500);
    c.ok((await c.text("result")).trim().length > 0, '"result" shows nothing after the user cancelled');
    await c.reject(false);
    await c.tx(() => c.click("send"), "pressing send again after a cancel");
    c.near(await c.fork.eth(TO), 6n * 10n ** 17n, 0n, "ETH the address has (wei)");
  });
}

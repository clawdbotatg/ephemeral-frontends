import { parseAbi } from "viem";
export const chain = 1;
const USDS = "0xdC035D45d973E3EC169d2276DDab16f1e407384F";
const SUSDS = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD";
const abi = parseAbi(["function ssr() view returns (uint256)", "function maxWithdraw(address) view returns (uint256)"]);
const U = n => BigInt(Math.round(n * 1e6)) * 10n ** 12n;
export const setup = async ({ fork, safe }) => {
  await fork.setEth(safe, "1");
  await fork.deal(USDS, safe, U(1000), 2);
};

export async function steps(c) {
  const rate = (Math.exp(Math.log(Number(await c.fork.read(SUSDS, abi, "ssr")) / 1e27) * 31_536_000) - 1) * 100;
  await c.step("shows 1000 USDS in the wallet and 0 in savings", async () => {
    await c.shows("wallet-balance", 1000);
    await c.shows("position", 0);
  });
  await c.step(`shows the rate from the chain (${rate.toFixed(2)}%)`, () => c.shows("rate", rate, 0.02));
  await c.step("deposits 100 USDS, signed once", async () => {
    await c.fill("amount", "100");
    const tx = await c.tx(() => c.click("deposit"), "typing 100 and pressing deposit");
    c.near(Number(await c.fork.read(SUSDS, abi, "maxWithdraw", [c.safe])) / 1e18, 100, 0.001, "USDS in savings");
    c.near(await c.fork.erc20(USDS, c.safe), U(900), 0n, "USDS left in the wallet (18 decimals)");
    c.ok(tx.txs.length >= 2, "the approve and the deposit must go to the wallet as one batch");
  });
  await c.step("leaves nothing approved", async () => c.near(await c.fork.allowance(USDS, c.safe, SUSDS), 0n, 0n, "USDS that savings may still take"));
  await c.step("both numbers update (900 and 100)", async () => {
    await c.shows("wallet-balance", 900);
    await c.shows("position", 100, 0.001);
  });
  await c.step("says it worked", async () => c.ok((await c.text("result")).trim().length > 0, '"result" is empty after a transaction that worked'));
  await c.step("withdraws 40 USDS", async () => {
    await c.fill("amount", "40");
    await c.tx(() => c.click("withdraw"), "typing 40 and pressing withdraw");
    c.near(await c.fork.erc20(USDS, c.safe), U(940), 0n, "USDS in the wallet (18 decimals)");
  });
  await c.step("stops a deposit over the wallet's balance", async () => {
    await c.fill("amount", "5000");
    await c.noTx(() => c.poke("deposit"), "typing 5000 with 940 USDS in the wallet and pressing deposit");
  });
  await c.step("Max then withdraw leaves nothing in savings", async () => {
    await c.click("max");
    await c.fork.call("evm_increaseTime", [86400]); // a day of interest: a typed number would now leave dust
    await c.fork.call("evm_mine");
    await c.tx(() => c.click("withdraw"), "pressing max and then withdraw");
    c.near(await c.fork.erc20(SUSDS, c.safe), 0n, 0n, "sUSDS left in the wallet");
    c.ok((await c.fork.erc20(USDS, c.safe)) >= U(1000) - 10n ** 12n, "the wallet should have its 1000 USDS back");
  });
  await c.step("the position shows 0", () => c.shows("position", 0));
}

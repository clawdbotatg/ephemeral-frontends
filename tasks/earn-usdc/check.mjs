import { parseAbi } from "viem";
export const chain = 8453;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const POOL = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AUSDC = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB";
const COMET = "0xb125E6687d4313864e53df431d5425969c15Eb2F";
const abi = parseAbi([
  "function getUtilization() view returns (uint256)",
  "function getSupplyRate(uint256) view returns (uint64)",
  "function getReserveData(address) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))",
]);
const U = n => BigInt(Math.round(n * 1e6));
const pct = s => Number((s.match(/(\d+(\.\d+)?)\s*%/) || [])[1]);
export const setup = async ({ fork, safe }) => {
  await fork.setEth(safe, "1");
  await fork.deal(USDC, safe, U(1000));
};

export async function steps(c) {
  const rows = c.app.locator('[data-test="source"]');
  const row = id => c.app.locator(`[data-test="source"][data-id="${id}" i]`).first();
  let list = [];
  await c.step("lists Aave, Compound and at least one Morpho vault, each with a rate", async () => {
    await row("aave").waitFor({ timeout: 30000 });
    await c.app.locator('[data-test="source"][data-id^="0x"]').first().waitFor({ timeout: 30000 }).catch(() => {});
    await c.page.waitForTimeout(1000);
    for (let i = 0; i < (await rows.count()); i++) list.push({ id: (await rows.nth(i).getAttribute("data-id")) || "", rate: pct(await rows.nth(i).innerText()) });
    c.ok(list.some(r => r.id === "compound"), "no row with data-id=compound");
    c.ok(list.some(r => /^0x[0-9a-fA-F]{40}$/.test(r.id)), "no Morpho vault row (data-id = the vault's address)");
    c.ok(list.every(r => r.rate >= 0), 'a row shows no rate like "4.21%"');
  });
  await c.step("best rate first", async () => c.ok(list.length > 1 && list.every((r, i) => i === 0 || list[i - 1].rate >= r.rate), "rows are not ordered by rate, highest first: " + list.map(r => r.rate).join(", ")));
  await c.step("Aave's and Compound's rates match the chain", async () => {
    const aave = (Number((await c.fork.read(POOL, abi, "getReserveData", [USDC]))[2]) / 1e27) * 100;
    const comp = (Number(await c.fork.read(COMET, abi, "getSupplyRate", [await c.fork.read(COMET, abi, "getUtilization")])) / 1e18) * 31_536_000 * 100;
    c.near(list.find(r => r.id === "aave").rate, aave, 0.4, "Aave's rate (%, on chain " + aave.toFixed(2) + ")");
    c.near(list.find(r => r.id === "compound")?.rate, comp, 0.4, "Compound's rate (%, on chain " + comp.toFixed(2) + ")");
  });
  await c.step("deposits 100 USDC into Compound, signed once", async () => {
    await row("compound").click();
    await c.fill("amount", "100");
    const tx = await c.tx(() => c.click("deposit"), "picking Compound, typing 100 and pressing deposit");
    c.near(await c.fork.erc20(COMET, c.safe), U(100), 5n, "USDC in Compound (6 decimals)");
    c.ok(tx.txs.length >= 2, "the approve and the deposit must go to the wallet as one batch");
    c.near(await c.fork.allowance(USDC, c.safe, COMET), 0n, 0n, "USDC Compound may still take");
  });
  await c.step("the numbers update (900 in the wallet, 100 in Compound)", async () => {
    await c.shows("wallet-balance", 900);
    await c.shows("position", 100, 0.01);
  });
  await c.step("Max then withdraw leaves nothing in Compound", async () => {
    await c.click("max");
    await c.fork.call("evm_increaseTime", [86400]); // a day of interest: a typed number would now leave dust
    await c.fork.call("evm_mine");
    await c.tx(() => c.click("withdraw"), "pressing max and then withdraw");
    c.near(await c.fork.erc20(COMET, c.safe), 0n, 0n, "USDC left in Compound (6 decimals)");
    await c.shows("wallet-balance", 1000, 0.1); // and the app is done with it before the next tap
  });
  await c.step("stops a deposit over the wallet's balance", async () => {
    await c.fill("amount", "5000");
    await c.noTx(() => c.poke("deposit"), "typing 5000 with 1000 USDC in the wallet and pressing deposit");
  });
  await c.step("deposits 50 USDC into Aave", async () => {
    await row("aave").click();
    await c.fill("amount", "50");
    await c.tx(() => c.click("deposit"), "picking Aave, typing 50 and pressing deposit");
    c.near(await c.fork.erc20(AUSDC, c.safe), U(50), 5n, "USDC in Aave (6 decimals)");
  });
}

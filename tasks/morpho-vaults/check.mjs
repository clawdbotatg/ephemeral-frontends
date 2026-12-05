import { parseAbi } from "viem";
export const chain = 8453;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const abi = parseAbi(["function asset() view returns (address)", "function balanceOf(address) view returns (uint256)", "function convertToAssets(uint256) view returns (uint256)"]);
const U = n => BigInt(Math.round(n * 1e6));
export const setup = async ({ fork, safe }) => {
  await fork.setEth(safe, "1");
  await fork.deal(USDC, safe, U(1000));
};

export async function steps(c) {
  let vault;
  const rows = c.app.locator('[data-test="vault"]');
  await c.step("lists at least 3 real USDC vaults, each with a rate", async () => {
    await rows.first().waitFor({ timeout: 30000 });
    const n = await rows.count();
    c.ok(n >= 3, `expected 3 or more vault rows, found ${n}`);
    for (let i = 0; i < n; i++) {
      const a = await rows.nth(i).getAttribute("data-address");
      c.ok(/^0x[0-9a-fA-F]{40}$/.test(a || ""), `vault row ${i + 1} has no data-address`);
      const asset = await c.fork.read(a, abi, "asset").catch(() => null);
      c.ok(asset?.toLowerCase() === USDC.toLowerCase(), `vault row ${i + 1} (${a}) is not a USDC vault on chain`);
      c.ok(/\d+(\.\d+)?\s*%/.test(await rows.nth(i).innerText()), `vault row ${i + 1} shows no rate like "4.21%"`);
    }
    vault = await rows.first().getAttribute("data-address");
  });
  await c.step("shows 1000 USDC in the wallet", () => c.shows("wallet-balance", 1000));
  await c.step("deposits 100 USDC into the first vault, signed once", async () => {
    await rows.first().click();
    await c.fill("amount", "100");
    const tx = await c.tx(() => c.click("deposit"), "picking the first vault, typing 100 and pressing deposit");
    const shares = await c.fork.read(vault, abi, "balanceOf", [c.safe]);
    c.near(await c.fork.read(vault, abi, "convertToAssets", [shares]), U(100), 100n, "USDC in the vault (6 decimals)");
    c.ok(tx.txs.length >= 2, "the approve and the deposit must go to the wallet as one batch");
    c.near(await c.fork.allowance(USDC, c.safe, vault), 0n, 0n, "USDC the vault may still take");
  });
  await c.step("the numbers update (900 in the wallet, 100 in the vault)", async () => {
    await c.shows("wallet-balance", 900);
    await c.shows("position", 100, 0.01);
  });
  await c.step("says it worked", async () => c.ok((await c.text("result")).trim().length > 0, '"result" is empty after a transaction that worked'));
  await c.step("stops a deposit over the wallet's balance", async () => {
    await c.fill("amount", "5000");
    await c.noTx(() => c.poke("deposit"), "typing 5000 with 900 USDC in the wallet and pressing deposit");
  });
  await c.step("Max then withdraw leaves nothing in the vault", async () => {
    await c.click("max");
    await c.fork.call("evm_increaseTime", [86400]); // a day of interest: a typed number would now leave dust
    await c.fork.call("evm_mine");
    await c.tx(() => c.click("withdraw"), "pressing max and then withdraw");
    c.near(await c.fork.read(vault, abi, "balanceOf", [c.safe]), 0n, 0n, "vault shares left");
    c.ok((await c.fork.erc20(USDC, c.safe)) >= U(999.99), "the wallet should have its 1000 USDC back");
  });
}

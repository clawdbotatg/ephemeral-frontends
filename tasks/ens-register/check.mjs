import { parseAbi } from "viem";
export const chain = 1;
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const REGISTRAR = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const UNIVERSAL = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const abi = parseAbi([
  "function isAvailable(string) view returns (bool)",
  "function getRegisterPrice(string, uint64, address) view returns (uint256 base, uint256 premium)",
  "function reverse(bytes, uint256) view returns (string, address, address)",
]);
const label = "ef" + Math.random().toString(36).slice(2, 12).replace(/[^a-z]/g, "x") + "test";
export const setup = async ({ fork, safe }) => {
  await fork.setEth(safe, "1");
  await fork.deal(USDC, safe, 500_000_000n);
};

export async function steps(c) {
  let price = 0n;
  await c.step('says "vitalik" is taken', async () => {
    await c.fill("name", "vitalik");
    await c.app.locator('[data-test="status"]').filter({ hasText: /taken/i }).waitFor({ timeout: 15000 });
  });
  await c.step(`says "${label}" is available`, async () => {
    await c.fill("name", label);
    await c.app.locator('[data-test="status"]').filter({ hasText: /available/i }).waitFor({ timeout: 15000 });
  });
  await c.step("shows one year's price from the chain", async () => {
    const [base, premium] = await c.fork.read(REGISTRAR, abi, "getRegisterPrice", [label, 31536000n, USDC]);
    price = base + premium;
    const p = Number(base + premium) / 1e6;
    await c.shows("price", p, p * 0.02);
  });
  await c.step("Start reserves the name (first signature)", () => c.tx(() => c.click("start"), "typing a free name and pressing start"));
  await c.step("Finish registers it after the wait (second signature)", async () => {
    await c.app.locator('[data-test="finish"]:not([disabled])').waitFor({ timeout: 120000 });
    await c.tx(() => c.click("finish"), "waiting for finish to turn on and pressing it");
    c.ok((await c.fork.read(REGISTRAR, abi, "isAvailable", [label])) === false, "after Finish the name is still available on chain: it was not registered");
    c.ok((await c.fork.allowance(USDC, c.safe, REGISTRAR)) === 0n, "USDC is still approved to the registrar after Finish: approve the exact price");
    c.near(500_000_000n - (await c.fork.erc20(USDC, c.safe)), price, price / 50n, "USDC spent (one year's price, 6 decimals)");
  });
  await c.step("the name is the wallet's primary name on chain", async () => {
    const r = await c.fork.read(UNIVERSAL, abi, "reverse", [c.safe, 60n]).catch(() => [""]);
    c.ok(r[0] === `${label}.eth`, `the wallet's primary name on chain is "${r[0]}", expected "${label}.eth"`);
  });
  await c.step("shows the primary name", () => c.app.locator('[data-test="primary"]').filter({ hasText: `${label}.eth` }).waitFor({ timeout: 20000 }));
}

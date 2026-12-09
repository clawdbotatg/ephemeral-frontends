export const chain = 1;
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const RAILGUN = "0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9"; // RailgunSmartWallet (proxy)
const E18 = 10n ** 18n;
export const setup = ({ fork, safe }) => fork.setEth(safe, "2");

export async function steps(c) {
  let zk = "";
  await c.step("shows 2 ETH and a 0zk address", async () => {
    await c.shows("eth-balance", 2);
    for (let t = 0; t < 60 && !/0zk1[0-9a-z]{100,}/.test(zk); t++) {
      zk = await c.text("zk-address").catch(() => "");
      await new Promise(r => setTimeout(r, 500));
    }
    c.ok(/0zk1[0-9a-z]{123}\b/.test(zk), `"zk-address" should show a 0zk address (0zk1 and 123 more characters). It shows: ${zk.slice(0, 80) || "(nothing)"}`);
  });
  const before = await c.fork.erc20(WETH, RAILGUN);
  await c.step("shields 1 ETH, signed once", async () => {
    await c.fill("amount", "1");
    await c.tx(() => c.click("shield"), "typing 1 and pressing shield");
    const got = (await c.fork.erc20(WETH, RAILGUN)) - before;
    c.ok(got >= (99n * E18) / 100n && got <= E18, `Railgun should hold about 1 more WETH (less its 0.25% fee). It holds ${got} wei more.`);
    c.near(await c.fork.eth(c.safe), E18, 0n, "ETH left in the wallet (wei)");
  });
  await c.step("says it worked", async () => c.ok((await c.text("result")).trim().length > 0, '"result" is empty after a transaction that worked'));
  await c.step("the wallet's ETH balance updates (1)", async () => c.shows("eth-balance", 1));
  await c.step("shows the private balance (0.9975 WETH)", async () => c.shows("private-balance", 0.9975, 0.0001, 90000));
  await c.step("stops shielding more than it holds", async () => {
    await c.fill("amount", "5");
    await c.noTx(() => c.poke("shield"), "typing 5 with 1 ETH in the wallet and pressing shield");
  });
}

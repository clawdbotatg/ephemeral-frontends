Base (8453):
- USDC: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (6 decimals).
- Aave v3 Pool: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`.
- aUSDC (what the wallet holds while deposited; its `balanceOf` is the position, in USDC, growing each second):
  `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB`.
- Deposit: `USDC.approve(pool, amount)` then `pool.supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)`.
- Withdraw: `pool.withdraw(address asset, uint256 amount, address to)`. To take everything, pass
  `type(uint256).max` (viem: `maxUint256`) as the amount. A typed number leaves dust, because the position grows.
- `pool.getReserveData(address asset)` returns a struct; with this ABI the rate is field `[2]`:
  `function getReserveData(address) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))`
- Aave's rate: `pool.getReserveData(USDC).currentLiquidityRate` is a yearly rate in ray: `Number(rate) / 1e27` = 0.0421 for 4.21%.

Compound v3 (the USDC market, "Comet"): `0xb125E6687d4313864e53df431d5425969c15Eb2F`.
- Position: `comet.balanceOf(wallet)`, in USDC.
- Deposit: `USDC.approve(comet, amount)` then `comet.supply(address asset, uint256 amount)`.
- Withdraw: `comet.withdraw(address asset, uint256 amount)`; `maxUint256` takes everything.
- Rate: `comet.getSupplyRate(comet.getUtilization())` is per second, 18 decimals: `Number(r) / 1e18 * 31_536_000`.

Morpho vaults:

The list comes from Morpho's API (the one outside call this app makes):

```ts
const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
const res = await fetch("https://api.morpho.org/graphql", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }) });
const items = (await res.json()).data.vaults.items;   // netApy is a fraction: 0.0421 = 4.21%. netApy and curators can be null.
```

Do not trust the API's addresses blindly: before listing a vault, read `asset()` on it and keep it only if it is USDC.

A vault is an ERC-4626:
- `balanceOf(address) → shares`, `convertToAssets(uint256 shares) → USDC` (the position).
- Deposit: `USDC.approve(vault, amount)` then `deposit(uint256 assets, address receiver)`.
- Withdraw some: `withdraw(uint256 assets, address receiver, address owner)`.
- Withdraw everything: `redeem(uint256 shares, address receiver, address owner)` with the whole share balance.
  Read the share balance just before sending. `withdraw` with a typed number leaves shares behind.

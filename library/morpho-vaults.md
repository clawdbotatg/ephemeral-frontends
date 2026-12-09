# Morpho vaults (earn interest on USDC; ERC-4626 vaults)
Also: morpho, metamorpho, vault, vaults, earn, interest, yield, rate, apy, deposit, withdraw, erc4626, 4626, curator

Base (8453). USDC: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (6 decimals).

There is no contract that lists the vaults. Do not look for vault addresses with your tools and do not write any
from memory. The app fetches the list from Morpho's API when it runs (this one outside call is allowed). Copy this:

```ts
const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
const res = await fetch("https://api.morpho.org/graphql", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }) });
const items = (await res.json()).data.vaults.items;   // netApy is a fraction: 0.0421 = 4.21%. Times 100 to show a percent. netApy and curators can be null.
```

Do not trust the API's addresses blindly: before listing a vault, read `asset()` on it and keep it only if it is USDC.

A vault is an ERC-4626:
- `balanceOf(address) → shares`, `convertToAssets(uint256 shares) → USDC` (the position).
- Deposit: `USDC.approve(vault, amount)` then `deposit(uint256 assets, address receiver)`.
- Withdraw some: `withdraw(uint256 assets, address receiver, address owner)`.
- Withdraw everything: `redeem(uint256 shares, address receiver, address owner)` with the whole share balance.
  Read the share balance just before sending. `withdraw` with a typed number leaves shares behind.

For Ethereum use chain id `1` and Ethereum's USDC.

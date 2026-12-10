# Research notes: best USDC yield on Base

## Addresses (all verified by reading)
- **USDC** `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` — 6 decimals, Base.
- **Aave v3 Pool** `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`. aUSDC position token: `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB`.
- **Compound v3 (Comet USDC)** `0xb125E6687d4313864e53df431d5425969c15Eb2F`.
- **Morpho vaults**: no listing contract. Fetch from `https://api.morpho.org/graphql` (this one outside fetch is allowed):
  ```
  query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{netApy curators{name}}}}}
  ```
  variables `{c:[8453], a:[USDC], n:6}`. `netApy` is a fraction (0.0421 = 4.21%), can be null. **Filter each: call `asset()` on the vault, keep only if it equals USDC** (I found `find` "Morpho vault" returns non-ERC4626 decoys and WETH vaults; the API list plus the `asset()` check is the way). ERC-4626 surface confirmed on e.g. `0x9971cc1ea379aa030f930e8fb62888f245e0a71b`.

## Reads (full signatures, units)
- Wallet balance: `USDC.balanceOf(address) → uint256`, 6 decimals.
- Aave rate: `Pool.getReserveData(address asset) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))` — `currentLiquidityRate` is field index 2, ray: `Number(rate)/1e27` → fraction (live: 0.0317 = 3.17%).
- Aave position: `aUSDC.balanceOf(wallet)` = USDC, 6 decimals, grows.
- Compound rate: `Comet.getSupplyRate(Comet.getUtilization()) → uint256` per-second, 18 dec: `Number(r)/1e18*31_536_000` → fraction.
- Compound position: `Comet.balanceOf(wallet)` = USDC, 6 decimals.
- Morpho position: `vault.balanceOf(wallet)` = shares → `vault.convertToAssets(shares)` = USDC, 6 decimals.
- Vault name: `name()` on the vault (or use API `name`).

## Sends (all simulated OK from the wallet)
- **Deposit (any)**: `USDC.approve(place, amount6)` (exact amount only), then:
  - Aave: `Pool.supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` (amount 6 dec, referral 0)
  - Compound: `Comet.supply(address asset, uint256 amount)`
  - Morpho: `Vault.deposit(uint256 assets, address receiver)`
- **Withdraw some**: Aave `Pool.withdraw(asset, amount, to)`; Compound `Comet.withdraw(asset, amount)`; Morpho `Vault.withdraw(uint256 assets, address receiver, address owner)`.
- **Max / withdraw-all** (Max button shows the position, converting shares for Morpho):
  - Aave & Compound: pass `maxUint256` as amount — both simulate clean, wallet ends back at full balance.
  - Morpho: read shares just before sending, `Vault.redeem(uint256 shares, address receiver, address owner)` with the whole share balance. (Typed `withdraw` leaves shares behind.)
- Approve then action can be sent in one batch (one wallet request); both simulate in order.

## Traps
- Aave/Compound balance grows between approve and tx; approve exact amount typed by the user, that's fine; max-withdraw uses maxUint256 so no dust problem.
- Morpho redeem shares grow each block; read shares immediately before send.
- API may be slow/fail: fall back to showing just Aave + Compound rows (still sorted by rate) rather than blocking the page.
- Rates: show `(fraction*100).toFixed(2) + "%"`; null netApy → show "—".
- Sort rows by fraction desc; best first; row `data-id`: `aave`, `compound`, or the vault address lowercase.
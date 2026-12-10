## Notes for the app author

### Addresses (all read/checked on chain, Base 8453)
- **USDC**: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` — 6 decimals. Also verified as Compound's baseToken.
- **Aave v3 Pool**: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5` (aToken aBasUSDC `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB`, 6 dec — position).
- **Compound v3 USDC market (Comet)**: `0xb125E6687d4313864e53df431d5425969c15Eb2F` (cUSDCv3, balanceOf is USDC, 6 dec).
- **Morpho vaults**: do NOT hardcode. `find "MorphoVault"` only returns old ERC-20 MorphoVault/strategy contracts (no `asset()`), and the one real-looking ERC-4626 I checked (`0x61ade9d562172c4245854c0d6db43d0d7fc855d8`) is **paused**. The library says the app must fetch vault addresses at runtime from `https://api.morpho.org/graphql` (POST, allowed outside-chain call):
  ```
  query vaults(first:$n, orderBy:TotalAssetsUsd, orderDirection:Desc,
    where:{chainId_in:$c, assetAddress_in:$a, listed:true}){
    items{address name state{totalAssetsUsd netApy curators{name}}}}
  ```
  variables `{c:[8453], a:[USDC], n:6}`. `netApy` is a fraction (0.0421 = 4.21%); may be null. Before listing a vault, read `asset()` on it on-chain and keep only if it equals USDC; also simulate/handle PausedError at deposit time.

### Reads
- Aave rate: `getReserveData(USDC)` → tuple; field **[2]** `currentLiquidityRate`, ray: `Number(r)/1e27` (checked: works, sensible value).
- Compound rate: `getSupplyRate(getUtilization())` → per-second, 18 dec. Checked: util `679970770292359245` → rate `776222340`; `Number/1e18*31_536_000*100` = 2.45%.
- Morpho rate: `state.netApy` from API only (fraction).
- Wallet USDC: `USDC.balanceOf(wallet)` (6 dec).
- Positions: Aave → aToken `balanceOf`; Compound → `comet.balanceOf(wallet)` (USDC units); Morpho vault → `convertToAssets(balanceOf(wallet))` (USDC units; shares may differ from assets).

### Writes (each action = approve then the call)
- **Aave**: `approve(pool, amt)` then `supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` — refCode `0`. **Simulated OK**: 1 USDC → +999999 aBasUSDC. Withdraw all: `withdraw(USDC, maxUint256, wallet)`.
- **Compound**: `approve(comet, amt)` then `supply(address asset, uint256 amount)`. **Simulated OK**: 1 USDC → +999999 balanceOf. Withdraw all: `withdraw(USDC, maxUint256)`.
- **Morpho vault** (ERC-4626): `approve(vault, amt)` then `deposit(uint256 assets, address receiver)`. Approve simulated OK; deposit sim could not complete (only paused vaults found on-chain), but signatures are `deposit/withdraw/redeem`. Partial withdraw: `withdraw(uint256 assets, address receiver, address owner)`. Max withdraw: `redeem(uint256 shares, address receiver, address owner)` with the full share balance read just before sending — `withdraw` with a typed number leaves shares behind.

### Traps
- Approve the exact amount, never max/unlimited.
- Amounts: parse user string as bigint × 10^6; never floats on chain.
- Aave/Compound withdraw-all: pass maxUint256, not a typed balance (position grows).
- Morpho max: redeem shares, not withdraw assets.
- Compound `getAssetInfoByAddress(USDC)` reverts — use `getUtilization`/`getSupplyRate` only.
- After a tx, invalidate/refetch every query; show errors on wallet rejection and stay usable.
- Row `data-id`: `aave`, `compound`, or vault address; row text must contain e.g. "4.21%". Best rate = highest of Aave ray rate, Compound per-second rate, Morpho netApy.
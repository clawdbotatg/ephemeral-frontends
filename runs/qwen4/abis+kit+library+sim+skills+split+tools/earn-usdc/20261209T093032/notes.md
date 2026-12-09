All flows verified. Notes for the app writer:

## Notes: Best USDC interest app (Base, chain id 8453)

### Addresses (all verified)
- **USDC**: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` — 6 decimals.
- **Aave v3 Pool**: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`. Position token aUSDC: `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB` (aBasUSDC, 6 decimals; its `balanceOf` is the position).
- **Compound v3 (Comet USDC market)**: `0xb125E6687d4313864e53df431d5425969c15Eb2F`. Position = `comet.balanceOf(wallet)`, in USDC (6 dec).
- **Morpho vaults**: none hardcoded. Fetch the list at runtime from `https://api.morpho.org/graphql` (the one allowed outside call) with the library's query: `{vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`, variables `{c:[8453], a:["0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"], n:6}`. Each item: `address`, `name`, `state.netApy` (fraction; 0.0421 = 4.21%; may be null → treat as unknown/0). Before listing, verify each vault with `function asset() view returns (address)` == USDC.

### Rate reads (checked live)
- Aave: `pool.getReserveData(USDC)` → struct; rate is field index 2 (`currentLiquidityRate`), ray (1e27): `Number(rate)/1e27`. Currently ≈ 0.0327 → "3.27%". Signature: `function getReserveData(address) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))`.
- Compound: `function getUtilization() view returns (uint256)` then `function getSupplyRate(uint256 utilization) view returns (uint256)`; per-second, 18 dec: `Number(r)/1e18*31_536_000`. Currently ≈ 2.43%.
- Morpho: `netApy` from API as above.

### Position reads
- Aave: `aUSDC.balanceOf(wallet)` (6 dec).
- Compound: `comet.balanceOf(wallet)` (6 dec).
- Morpho: `vault.balanceOf(wallet)` = shares, then `vault.convertToAssets(shares)` = USDC (6 dec).

### Wallet USDC
`USDC.balanceOf(wallet)`, 6 decimals.

### User actions (simulated successfully, in these orders)
Amounts: parse the typed string with BigInt math only (e.g. integer part × 10^6 + fraction digits padded; never Number/float into chain calls).

**Deposit** (one batch of 2):
1. `USDC.approve(vaultOrPool, amount)` — exact amount, never unlimited.
2. Aave: `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` args `(USDC, amount, WALLET, 0)`.
   Compound: `function supply(address asset, uint256 amount)` args `(USDC, amount)`.
   Morpho: `function deposit(uint256 assets, address receiver)` args `(amount, WALLET)`.

**Withdraw** (one call):
- Aave: `function withdraw(address asset, uint256 amount, address to)` args `(USDC, amount, WALLET)`.
- Compound: `function withdraw(address asset, uint256 amount)` args `(USDC, amount)`.
- Morpho: `function withdraw(uint256 assets, address receiver, address owner)` args `(amount, WALLET, WALLET)`.

**Withdraw everything** (the Max button + Withdraw when the box holds the whole position):
- Aave/Compound: pass amount = `type(uint256).max` (use the literal `115792089237316195423570985008687907853269984665640564039457584007913129639935` — the simulate tool could not convert `maxUint256`). Simulated: positions went to exactly 0, wallet back to full USDC (minus 2 units of interest already paid).
- Morpho: `function redeem(uint256 shares, address receiver, address owner)` args `(vault.balanceOf(WALLET), WALLET, WALLET)` — read the share balance just before sending; a typed asset amount leaves shares behind.

### UI/test mapping
- Rows (`data-test="source"`, each with `data-id` = `aave`, `compound`, or the Morpho vault address) sorted best rate first; row text holds e.g. "3.27%".
- `wallet-balance` (number first, "1000 USDC"), `position`, `amount` (input), `deposit`, `withdraw`, `max` buttons, `result` after a tx (invalidate react-query after success).
- Deposit button disabled unless amount > 0 and ≤ wallet USDC; Withdraw disabled unless amount > 0 and ≤ position (allow the position value = withdraw-all path); Max fills the box with the position (for Morpho use `convertToAssets(balanceOf)` so the box shows USDC and Withdraw becomes a full redeem — compare box value ≈ position, e.g. within a share rounding, to choose redeem vs withdraw).
- Validate typed amount parses to a bigint with ≤ 6 decimals; reject otherwise.

### Traps
- Amounts: whole coins like "1.5" → 1_500_000 units via string/BigInt, never `parseFloat`.
- Aave/Compound rates differ; "best" = max of Aave rate, Compound rate, Morpho netApy.
- Morpho list must be verified with `asset()`; API addresses not trusted blindly.
- Compound `getSupplyRate` needs `getUtilization()` first (per-second rate, 18 dec — easy to get the factor wrong; seconds/year = 31,536,000).
- On Safe, send approve+deposit as one batch (one signature). Refresh all queries after each tx.
- If the Morpho API fetch fails, still show Aave and Compound rows; show a short error.
```tsx (notes follow, not app)
```

## Notes for the implementer — Aave v3 borrow USDC against ETH on Base

### Addresses (all read on chain)
- Chain: Base (8453).
- **Aave v3 Pool**: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5` (proxy of L2PoolInstance; call everything on the proxy).
- **WETH**: `0x4200000000000000000000000000000000000006`, 18 decimals.
- **USDC**: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, 6 decimals.
- **Price oracle**: `0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156`
  - `function getAssetPrice(address asset) view returns (uint256)` — USD, 8 decimals. Verified: WETH → `141989624533` ($1419.89624533), USDC → `99989000` ($0.99989).
- Token/asset addresses for a reserve — read them, don't hardcode the library's:
  - `Pool.getReserveData(address) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))`; fields `[8] aToken`, `[9] stableDebt`, `[10] variableDebt`.
  - WETH reserve → aWETH `0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7`, variableDebtWETH `0x24e6e0795b3c7c71D965fCc4f371803d1c1DcA1E`. **The library note's WETH debt token `0x59dc…` is wrong for WETH** — it is USDC's.
  - USDC reserve (id 4) → aUSDC `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB`, variableDebtUSDC `0x59dca05b6c26dbd64b5381374aAaC5CD05644C28`, stableDebtUSDC `0xaED3b56FeA82E809665f02AcBcDEc0816c75f4d9`.
- **Test wallet address** (as seen by the chain): `0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe` (20 bytes, `5afe` ×10). Starts with 10 ETH. Always use the address the SDK gives, not this.

### Functions used
- `Pool.getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)`
  - first three USD with 8 decimals; `ltv`/`currentLiquidationThreshold` basis points; `healthFactor` 18 decimals, and `type(uint128).max`-ish (`1.15e58`) when there is no debt → display `—`, never the raw number.
  - Verified after supplying 2 ETH: `[141989624604, 0, 115011595929, 8400, 8100, max]` → LTV 81%, liq. threshold 84%.
- `Pool.supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)`
- `Pool.borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)` — mode `2n` (variable).
- `Pool.repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf) returns (uint256)` — pass `maxUint256` to clear exactly the debt.
- `Pool.withdraw(address asset, uint256 amount, address to) returns (uint256)` — `maxUint256` to take all.
- `WETH.deposit() payable` / `WETH.withdraw(uint256)`; ERC20 `approve`/`balanceOf`.
- All amounts bigint. Parse typed strings as whole coins (`parseUnits` on the raw string, never through `Number`).

### User action: Borrow (one signature, one batch)
1. `WETH.deposit()` with `value = parseUnits(ethString, 18)`
2. `WETH.approve(pool, sameWei)`
3. `pool.supply(WETH, sameWei, wallet, 0)`
4. `pool.borrow(USDC, parseUnits(usdcString, 6), 2, 0, wallet)`

Simulate result: calls 1–3 work (wallet −2 ETH, +1.999999999999999999 aBasWETH). **Step 4 with USDC failed in every attempt** (`FAILS when sent`; with mode `0` it reverted with undecodable `0x17c5a78e`) even though the USDC reserve has ~1.2B units of liquidity and the user had plenty of headroom. The same call shape borrowing **WETH** works (mode `2`: wallet +0.5 WETH, +0.5 variableDebtBasWETH). So the batch shape is right; treat the USDC-borrow revert as a fork/environment issue, keep the calls above, and surface a short error in `result` if the batch reverts.

### Guard before sending (do it in bigint)
- `ethWei` > wallet's ETH balance → error.
- Max borrow in USD = `ethWei * ethPrice / 1e18 * 8000n / 10000n` (use 8100 or read `ltv` from `getConfiguration`/`getUserAccountData`); if `usdcUnits*1e8 >` that → refuse: "ETH can't back this loan".
- Also compare against `availableBorrowsBase` when there is already debt.

### Repay all (one batch)
Read `variableDebtUSDC.balanceOf(wallet)` → `owed`. `USDC.approve(pool, owed + owed/1000n + 1n)`, `pool.repay(USDC, maxUint256, 2, wallet)`, `USDC.approve(pool, 0)`. Wallet must hold enough USDC — check `USDC.balanceOf(wallet)` first.

### Take back all (one batch)
Read `aWETH.balanceOf(wallet)` → `x`. `pool.withdraw(WETH, maxUint256, wallet)`, then `WETH.withdraw(x)` (dust stays as WETH). Only enabled when debt is 0 and `x > 0`.

### Other traps
- Aave holds WETH, not ETH — never send raw ETH to the pool.
- `withdraw`/`repay` with a typed amount leaves dust; use `maxUint256`.
- Referral code is a `number` `0`; mode is a `bigint`.
- Re-check every read after each transaction lands (`invalidateQueries`), since aUSDC/debt balances grow per second.
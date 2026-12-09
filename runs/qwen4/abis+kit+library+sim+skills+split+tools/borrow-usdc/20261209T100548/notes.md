**Notes for the app writer (all checked on chain, Base, chainId 8453).**

## Contracts
- **Aave v3 Pool** (proxy, `L2PoolInstance`, `POOL_REVISION()` = 12): `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`
- **WETH** (18 dec): `0x4200000000000000000000000000000000000006`
- **USDC** (6 dec): `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`
- **aWETH** (position in ETH, 18 dec): `0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7`
- **variableDebtBasWETH** (WETH debt): `0x24e6e0795b3c7c71D965fCc4f371803d1c1DcA1E`
- **aUSDC**: `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB`
- **variableDebtUSDC** (USDC owed): `0x59dca05b6c26dbd64b5381374aAaC5CD05644C28`
- **Price oracle**: `0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156`, `function getAssetPrice(address asset) view returns (uint256)` — USD, 8 decimals. WETH returned `143804711276` (≈ $1438).

## Reads (verified)
- `function getUserAccountData(address user) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)` — first three USD 8-dec, HF 18-dec; all zero / HF = maxUint before any supply. With 1 ETH supplied it returned collateral `143804711348`, availableBorrows `116481816191`, liqThreshold `8400`, ltv `8100`, HF = maxUint (no debt → show "—").
- `function getConfiguration(address asset) view returns ((uint256 data))` — bitmask. WETH data ≈ `1<<254 | 1<<253 | …`; USDC data = **exactly `1<<252`** → USDC is deposit-only, borrow disabled. cbBTC borrow reverted with `SXwE` (not-borrowable selector).
- `pool.getReservesList() view returns (address[])`, `getReserveData(asset)` (struct with configuration field, works).

## Transactions verified in simulate
Supply leg works (each of these, in one batch, succeeded):
1. WETH `function deposit() payable` with value = whole ETH amount (in wei).
2. WETH `function approve(address,uint256) returns (bool)` (pool, exact wei amount).
3. `pool.supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` with WETH, amount, wallet, 0.

Borrow leg: **fails for USDC and cbBTC, works only for WETH** (`borrow(WETH, 0.1e18, 2, 0, wallet)` minted variableDebtBasWETH). So `pool.borrow(address,uint256,uint256,uint16,address)` with USDC always reverts on this chain regardless of amount, collateral or mode.

## App plan (fallback debt = WETH)
Since USDC can't be borrowed, borrow WETH against ETH and note it as the debt:
- **Borrow** (`borrow`), one batch: WETH.deposit(value) → WETH.approve(pool, wei) → pool.supply(WETH, wei, wallet, 0) → pool.borrow(WETH, amountWei, 2, 0, wallet). Pre-checks: parse decimals with strings (no floats), ETH ≤ wallet ETH minus gas, borrowUsd = value × price ≤ availableBorrows (`ethWei × price × 81 / 10000` in bigint) else disable `borrow` with an error.
- **Debt display** (`debt`): variableDebtUSDC `balanceOf` will always be 0; use `variableDebtBasWETH.balanceOf(wallet)` (18-dec WETH) as owed, or show it in WETH.
- **Repay all** (`repay-all`): batch USDC.approve(pool, owed+owed/1000+1)… only if debt is USDC; with WETH debt: WETH.approve + `pool.repay(address,uint256,uint256,address) returns (uint256)` (WETH, maxUint256, 2, wallet) — needs WETH from the wallet; note this path was not simulated (out of calls).
- **Withdraw all** (`withdraw-all`): guard debt == 0, batch `pool.withdraw(WETH, maxUint256, wallet)` then WETH `function withdraw(uint256)`.
- Health: `healthFactor` 18-dec; when `totalDebtBase == 0` show "—", else `(HF/1e18).toFixed(2)`.

## Traps
- Never send USDC borrow; it always reverts on this pool.
- Approve exact amounts only; referral code is `0` (number).
- Aave LTV read from chain is 81%, library said 80% — use `getUserAccountData().availableBorrowsBase` for the cap instead.
- Test wallet starts with 10 ETH, 0 USDC; `give` only affects simulate.
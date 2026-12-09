# Aave v3 (lending: deposit, earn interest, borrow, repay)
Also: aave, lend, lending, supply, deposit, withdraw, earn, interest, yield, rate, apy, borrow, loan, repay, collateral, health, aUSDC, aWETH, debt

## Deposit and withdraw USDC on Base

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
- Aave's rate: `pool.getReserveData(USDC).currentLiquidityRate` is a yearly rate in ray: `Number(rate) / 1e27` = 0.0421 for 4.21%. Times 100 to show a percent.

## Borrow USDC against ETH on Base

- WETH: `0x4200000000000000000000000000000000000006`.
- aWETH (the ETH put up; `balanceOf` in ETH): `0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7`.
- Variable debt USDC (`balanceOf` = USDC owed, growing each second): `0x59dca05b6c26dbd64b5381374aAaC5CD05644C28`.

Aave takes WETH, not ETH. Put up + borrow, one batch of four calls:
1. `WETH.deposit()` with the ETH as value
2. `WETH.approve(pool, amount)`
3. `pool.supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` with WETH
4. `pool.borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)` with USDC, mode `2`

- `pool.getUserAccountData(wallet)` → `(totalCollateralBase, totalDebtBase, availableBorrowsBase, currentLiquidationThreshold, ltv, healthFactor)`.
  The first three are US dollars with 8 decimals. `healthFactor` has 18 decimals (no debt: a huge number).
- Before anything is put up, `getUserAccountData` is all zeros. To refuse a loan the ETH can't back, price it yourself:
  - Aave's price oracle: `0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156`. `getAssetPrice(address asset) → uint256`, US dollars with 8 decimals (WETH's price).
  - ETH's loan-to-value on Aave Base is 80%: the most it will lend is `ethAmount × price × 0.80` dollars.
    Refuse above that. (Do the math in bigint.)
- With no debt the health factor is a huge number: show "—", not the number.
- Repay all, one batch: read what is owed just before sending; `USDC.approve(pool, owed + owed / 1000 + 1)` (the debt
  grows until it lands), `pool.repay(USDC, maxUint256, 2, wallet)` (max = exactly what is owed), then
  `USDC.approve(pool, 0)` so nothing stays approved.
- Take back all, one batch: `pool.withdraw(WETH, maxUint256, wallet)`, then `WETH.withdraw(x)` with `x` = the aWETH
  balance read just before sending (the few wei it grew stay as WETH).
- `interestRateMode` and amounts are `bigint` (`2n`); `referralCode` is a `number` (`0`).

On another network or for another coin: the pool's `getReserveData(asset)` gives that coin's aToken and debt token
addresses. Read them, never guess them.

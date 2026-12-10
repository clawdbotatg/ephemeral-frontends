Full cycle verified: ETH back, debt zero, health back to max. Notes for the writer:

## Notes: Aave v3 borrow app on Base

### Contracts (all verified via tools/library, Base, chain 8453)
- **Aave v3 Pool**: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`
- **USDC**: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (6 decimals)
- **WETH**: `0x4200000000000000000000000000000000000006` (18 decimals)
- **aWETH** (ETH position): `0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7` (balanceOf = wei of ETH)
- **variableDebtBasUSDC** (debt): `0x59dca05b6c26dbd64b5381374aAaC5CD05644C28` (balanceOf = USDC owed, 6 dec)
- **Price oracle**: `0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156` — checked: `getAssetPrice(WETH)` = `150268817280` = $1502.68, USD 8 decimals

### Reads
- `pool.getUserAccountData(address) returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)` — first three USD 8-dec; `healthFactor` 18-dec; when debt = 0 it returns maxUint256 (checked) → display "—" then.
- `aWETH.balanceOf(wallet)` → collateral in wei (18 dec).
- `debtToken.balanceOf(wallet)` → debt in USDC 6-dec.
- `oracle.getAssetPrice(address) returns (uint256)` → USD 8-dec.
- Also read USDC and ETH balances for validation.

### Transactions (all simulated successfully, in this order)

**Borrow (one signature — batch of 4 calls to the Safe):**
1. `WETH.deposit() payable` with `value` = ethWei
2. `WETH.approve(pool, ethWei)`
3. `pool.supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` → `(WETH, ethWei, wallet, 0)`
4. `pool.borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)` → `(USDC, usdcUnits, 2, 0, wallet)` — mode `2n` = variable, `referralCode` is a plain `number` 0

**Repay all (batch of 3):**
1. `USDC.approve(pool, owed + owed/1000n + 1n)` — read `debtToken.balanceOf` just before; exact amount, no unlimited
2. `pool.repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf)` → `(USDC, maxUint256, 2, wallet)` — max means "pay exactly what is owed"
3. `USDC.approve(pool, 0)` — cleanup

**Take back all (batch of 2):** only enabled when debt balance = 0
1. `pool.withdraw(address asset, uint256 amount, address to)` → `(WETH, maxUint256, wallet)`
2. `WETH.withdraw(uint256)` with x = aWETH balance read just before sending (leaves ~dust WETH in the wallet; acceptable — net cost seen: 1 wei)

### Validation / refusal logic (checked math)
- Max borrowable = `ethWei × ethPrice(1e8) × 80n / 1e8 / 1e6` whole USDC (6 dec), all bigint. Library says ETH LTV on Base is 80% (oracle check confirms prices in USD 8-dec). Refuse (short error, button stays usable) if borrow > that.
- Refuse if borrow = 0, collateral = 0, non-numeric, or ETH/wallet balance insufficient (keep gas headroom, e.g. require ETH balance > collateral + 0.001 ETH).
- Repay-all needs wallet USDC balance ≥ debt; withdraw-all disabled while debt > 0.

### Traps
- Parse user input with a decimal-string → bigint helper (e.g. `BigInt(parts[0]) * 10n**dec + BigInt(paddedFrac)`), never `parseFloat` on chain values.
- Health factor with no debt is maxUint256 → render "—" (`data-test="health"` element still must exist).
- `referralCode` args are numbers, `interestRateMode` and amounts are bigint.
- After each tx: `refetch`/invalidate queries so aWETH balance, debt, health, USDC and ETH numbers all refresh.
- Show errors from `sendUserOperation`/revert briefly in the `result` element; catch and stay usable.
- Test names: `collateral` (aWETH balance, e.g. "0.9999 ETH" — number first), `debt` (e.g. "500 USDC"), `health`, `collateral-amount`, `borrow-amount`, `borrow`, `repay-all`, `withdraw-all`, `result`.

Simulate-verified results: borrow of 500 USDC against 1 ETH gave healthFactor ≈ 2.52 (2524541373205449308 / 1e18); repay-all + withdraw-all left aWETH = 0, debt = 0, wallet health = max, ETH returned (minus 1 wei dust).
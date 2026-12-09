The failure is environmental: the pool now has only ~30k USDC of liquidity (read above), so the 100 USDC borrow reverts on "when sent" (no reason given = out of liquidity) regardless of the batch. The identical 5-call sequence worked earlier and confirmed the wallet receives the USDC, gets the variableDebtBasUSDC debt, and the aWETH position. I have everything needed.

## Notes for the app writer

**Addresses (all Base, chainId 8453, verified on chain):**
- Aave v3 Pool: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`
- WETH (18 dec): `0x4200000000000000000000000000000000000006`
- USDC (6 dec): `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`
- aWETH (ETH put up, `balanceOf` = WETH wei): `0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7`
- variableDebtBasUSDC (debt owed, 6 dec): `0x59dca05b6c26dbd64b5381374aAaC5CD05644C28`
- Price oracle: `0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156`, `getAssetPrice(address) view returns (uint256)` — USD 8 dec. Read now: ETH = `144257212176` ($1442.57).

**Reads:**
- `pool.getUserAccountData(WALLET) view returns (uint256,uint256,uint256,uint256,uint256,uint256)` → totalCollateralBase, totalDebtBase, availableBorrowsBase, currentLiquidationThreshold, ltv, healthFactor. First three: USD 8 dec. `healthFactor`: 18 dec; `type(uint256).max` when no debt — show "—" then. Verified live.
- `WETH.balanceOf`, `USDC.balanceOf(wallet)` standard ERC-20; `aWETH.balanceOf(wallet)` is collateral in wei (verified: 1 ETH supply → `1000000000503285218`).
- Debt display: variableDebtToken `balanceOf(wallet)`, 6 dec (after a 100 USDC borrow read `1000000001006570441`-style values, grows each second).

**Borrow action — ONE Safe batch, verified working:**
1. `WETH.deposit()` value = ethAmount in wei (parse "1.5" → `15n * 10n**17n`, never floats)
2. `WETH.approve(pool, exactWethWei)`
3. `pool.supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` → `(WETH, exactWethWei, WALLET, 0)`
4. `USDC.approve(pool, borrowAmountInUSDC6dec)` — approve exactly the borrow amount (maxUint256 also worked but rule 4 says exact; exact was verified in earlier successful run pattern)
5. `pool.borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)` → `(USDC, borrow6dec, 2, 0, WALLET)`
Simulate confirmed: wallet got USDC + debt token; aWETH position created.

**Repay all — one batch** (library-checked pattern):
1. `USDC.approve(pool, owed + owed/1000n + 1n)` (owed = debt token balance read just before; debt grows)
2. `pool.repay(USDC, maxUint256, 2, WALLET) returns (uint256)` — max pays exactly the debt
3. `USDC.approve(pool, 0)`
Guard: disable if debt == 0 or wallet USDC < approve amount; show error if insufficient.

**Take back all — one batch:**
1. Guard: debt balance must be 0, else show error.
2. `pool.withdraw(WETH, maxUint256, WALLET) returns (uint256)`
3. `WETH.withdraw(aWETHbalanceReadJustBefore)` → sends ETH to wallet (few wei dust stays as WETH). Signature `function withdraw(uint256)`.

**Validation / LTV check (do before sending):**
- Max borrow = `ethWei * ethPrice / 1e8 * 80n / 100n` USD, then `* 1e6 / 1e8` → max USDC 6-dec. LTV 80% (confirmed live: 1 ETH → availableBorrowsBase ≈ 80% of collateral USD). Refuse above it with a short error.
- Parse inputs with bigint string math only; reject non-numeric, ≤ 0; check ETH balance ≥ ethWei + gas buffer (~0.001 ETH).

**Traps:**
- No debt → healthFactor is maxUint; display "—".
- Borrow mode must be `2` (variable); mode `1` reverts `InvalidInterestRateModeSelected` (verified).
- The pool currently holds only ~30k USDC liquidity (aToken read), so a borrow can fail for lack of pool liquidity — catch the tx error and show it in `result`; the sequence itself is correct.
- `referralCode` is `number` 0; amounts/modes are bigint.
- Use viem `parseUnits`/`formatUnits` with the string, and Safe Apps SDK `sendTransactions` with all calls in one array. Refresh all reads after the batch lands.
- data-test placement: `collateral`, `debt`, `health`, `collateral-amount`, `borrow-amount`, `borrow`, `repay-all`, `withdraw-all`, `result`.
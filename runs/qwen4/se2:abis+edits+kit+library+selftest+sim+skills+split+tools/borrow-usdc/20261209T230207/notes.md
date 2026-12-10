All verified on chain and in simulate. Notes:

## Contracts (Base, all read/checked)
- **Aave v3 Pool** `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5` — proxy over L2PoolInstance; ABI confirmed.
- **USDC** `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` — 6 decimals.
- **WETH** `0x4200000000000000000000000000000000000006` — 18 decimals (Aave takes WETH, not ETH).
- **aWETH** `0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7` — aToken for the collateral; `balanceOf` in wei-ETH, grows with rewards.
- **variableDebtUSDC** `0x59dca05b6c26dbd64b5381374aAaC5CD05644C28` — `balanceOf` = USDC owed (6 dec), grows each second.
- **Price oracle** `0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156` — `getAssetPrice(WETH) → uint256`, USD 8 decimals. Read live: 150815494949 → $1508.15.

## Reads
- `pool.getUserAccountData(address user) returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint16 currentLiquidationThreshold, uint16 ltv, uint256 healthFactor)` — first three USD 8 dec; healthFactor 18 dec; all zeros when no position; healthFactor = huge max-uint when debt = 0 → show "—" then. (Live check: after 1 ETH supplied + 500 USDC borrowed: `["150815495025","49999500200","72161050770",8400,8100,"2533725643541532841"]`, debt token balance 500000002.)
- Debt: `variableDebtUSDC.balanceOf(wallet)` (6 dec). Collateral shown: `aWETH.balanceOf(wallet)` (18 dec).
- `oracle.getAssetPrice(asset)`.

## Signatures (all seen working in simulate)
- `function approve(address,uint256)` on tokens; `function deposit() payable` on WETH.
- `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` — referralCode `0`.
- `function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)` — USDC asset, mode `2` (variable), amount 6 dec.
- `function repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf) returns (uint256)` — amount `maxUint256` repays exactly the debt (worked).
- `function withdraw(address asset, uint256 amount, address to) returns (uint256)`.
- `function withdraw(uint256)` on WETH (unwrap).

## User actions (each = one Safe batch, one signature)
**Borrow** (collateral `ethWei`, borrow `usdc6`):
1. `WETH.deposit()` value = ethWei
2. `WETH.approve(pool, ethWei)`
3. `pool.supply(WETH, ethWei, wallet, 0)`
4. `pool.borrow(USDC, usdc6, 2, 0, wallet)`
Simulated all four: wallet ends +500 USDC, +1 aWETH. ✔

**Repay all**:
1. read `variableDebtUSDC.balanceOf(wallet)` just before → `owed`; approve `owed + owed/1000 + 1`
2. `USDC.approve(pool, that)`
3. `pool.repay(USDC, maxUint256, 2, wallet)`
4. `USDC.approve(pool, 0)`
Simulated: debt → 0. ✔ (Needs wallet USDC balance ≥ owed; check before enabling.)

**Take back all** (enabled when debt = 0 and aWETH > 0):
1. read `aWETH.balanceOf(wallet)` just before → `x`
2. `pool.withdraw(WETH, x, wallet)`
3. `WETH.withdraw(x)` — unwraps exactly x (balance can't drop between read and tx), whole ETH lands in wallet.
Simulated: all 9 calls of borrow→repay→withdraw chain worked, wallet back to ~10 ETH, debt 0. ✔

## Traps
- **`pool.withdraw(WETH, maxUint256, ...)` REVERTED on this chain** (unknown reason) even with the library note saying it works. Use the read-balance amount `x` instead — that worked.
- Refuse unbacked loans client-side in bigint: `usdcMax = ethWei * price * 4n / (5n * 10n**10n)` (LTV 80%; = 1.2e12 units for 1 ETH at $1508). Verified against live `availableBorrowsBase`.
- No-debt healthFactor is a max number — display "—".
- Debt grows every second: repay approves `owed + owed/1000 + 1`, repays with maxUint256.
- Parse user input with `parseUnits` on the trimmed string only (never Number/float); disable Borrow on empty/zero/invalid, insufficient ETH balance (keep ~0.001 ETH margin for nothing? actually WETH.deposit needs ethWei ≤ balance — require ethWei ≤ balance), and borrow > usdcMax.
- Refresh all numbers (react-query `invalidateQueries`) after the batch lands; show success/error in `data-test="result"`.

## data-test
`collateral-amount`, `borrow-amount` (inputs), `borrow`, `repay-all`, `withdraw-all` (buttons), `collateral`, `debt`, `health`, `result`.
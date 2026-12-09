## Notes for the app writer

**Addresses (Base, all read/verified):**
- Aave v3 Pool: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`
- WETH: `0x4200000000000000000000000000000000000006` (18 dec) — wrap with `function deposit() payable` (value = ETH), unwrap `function withdraw(uint256 wad)`
- USDC: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (6 dec)
- aWETH (collateral position): `0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7` — `balanceOf(wallet)` in wei ETH
- variableDebtUSDC (debt): `0x59dca05b6c26dbd64b5381374aAaC5CD05644C28` — `balanceOf(wallet)` in USDC (6 dec), grows each second
- Price oracle: `0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156`, `function getAssetPrice(address) view returns (uint256)` — USD 8 dec. Read: WETH = 144419000000 ($1444.19).

**Reads:**
- `function getUserAccountData(address) view returns (uint256,uint256,uint256,uint256,uint256,uint256)` on the Pool: `(totalCollateralBase, totalDebtBase, availableBorrowsBase, currentLiquidationThreshold, ltv, healthFactor)`. First three = USD 8 dec; HF = 18 dec; with no debt HF is `type(uint128).max` (show "—"). All zeros before any deposit. (Checked: with 2 WETH supplied → collateralBase 288838000146, ltv 8100, liqThreshold 8400.)
- aWETH.balanceOf → `data-test="collateral"` (wei, 18 dec). Debt balance → `data-test="debt"` (6 dec). Health factor from getUserAccountData → `data-test="health"` (divide by 1e18).

**Actions (each = ONE Safe batch):**

*Borrow* (`data-test="borrow"`), 4 calls:
1. `WETH.deposit()` value = ETH amount (wei)
2. `function approve(address,uint256)` on WETH: pool, exact wei amount
3. `function supply(address,uint256,address,uint16)` on Pool: WETH, wei amount, wallet, 0
4. `function borrow(address,uint256,uint256,uint16,address)` on Pool: USDC, USDC amount (6 dec), `2` (variable), 0, wallet
Simulated: calls 1–3 always work; call 4 with WETH as asset **works** (+WETH balance appears). ⚠️ USDC borrow failed in every simulation (amounts 1, 1e6, 1e7, 1e8 wei-units; reason "FAILS when sent", while stable mode 1 gives `InvalidInterestRateModeSelected`; reserve has liquidity, aToken exists, USDC borrow after supplying USDC gives `LtvValidationFailed`). USDC has no LTV as collateral in this deployment, and the fork's USDC borrow path appears broken/limited. Still write the call as specified (it is the correct Aave call); catch failures and show the revert text in `data-test="result"`. Do not retry silently.

*Pre-check before Borrow:* ETH price via oracle; max borrowable USD = `ethWei × price / 1e18 × 80 / 1e8` dollars; refuse if `usdcAmount × 1e6 × 100 > that in basis points` (bigint math). Also require ETH balance ≥ amount + ~0.001 ETH gas headroom, and USDC balance ≥ usdcAmount only at repay time.

*Repay all* (`data-test="repay-all"`), 3 calls (read debt just before):
1. `USDC.approve(pool, owed + owed/1000 + 1)` (debt grows)
2. `pool.repay(USDC, maxUint256, 2, wallet)` → `function repay(address,uint256,uint256,address) returns (uint256)` (max = pay exactly current debt incl. accrued)
3. `USDC.approve(pool, 0)`
Refuse if wallet USDC balance < owed.

*Withdraw all* (`data-test="withdraw-all"`), 2 calls (read aWETH balance just before, as wei `x`):
1. `pool.withdraw(WETH, maxUint256, wallet)` → `function withdraw(address,uint256,address) returns (uint256)`
2. `WETH.withdraw(x)` (a few grown wei stay as WETH)
Refuse while debt token balanceOf > 0.

**Traps:**
- Aave takes WETH, never ETH — must wrap in the same batch.
- Exact approvals only; borrow amount from the input is a bigint parsed from the decimal string (no floats).
- `interestRateMode` = bigint `2`, referralCode = number `0`.
- Debt grows every second: repay approves debt + 0.1% + 1 wei and repays `maxUint256`.
- Health factor with no debt is 128-uint max — render "—", and only show `data-test="health"` safe/unsafe coloring vs 1e18 when debt > 0.
- Wallet address/network come from the Safe Apps SDK, not window.ethereum; use `WALLET` = the connected Safe address everywhere.
- On user rejection/cancel, keep UI usable and put a short error in `data-test="result"`.
- Refetch all balances + getUserAccountData after every landed transaction.
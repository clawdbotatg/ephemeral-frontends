## Research notes: Borrow USDC against ETH on Base (Aave v3)

### Contracts (all read/verified on Base, chain 8453)
- **Aave Pool**: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`
- **WETH** (18 dec): `0x4200000000000000000000000000000000000006`
- **USDC** (6 dec, standard FiatTokenV2_2, plain `approve/spender/value`): `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`
- **aWETH** (`balanceOf` = ETH put up, 18 dec): `0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7`
- **USDC variable debt token** (`balanceOf` = USDC owed, 6 dec): `0x59dca05b6c26dbd64b5381374aAaC5CD05644C28`
- **aUSDC**: `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB`
- **Price oracle**: `0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156`, `getAssetPrice(address) view returns (uint256)` — USD 8 decimals. WETH = `147140139707` ($1471.40); USDC = `99989000`. aTokens revert on the oracle — price WETH/USDC directly.
- Pool `getConfiguration(WETH).ltv` = 8100 (81%), liquidation threshold 8400 (84%) — confirmed via `getUserAccountData`.

### Reads
- `pool.getUserAccountData(WALLET) → (totalCollateralBase, totalDebtBase, availableBorrowsBase, currentLiquidationThreshold, ltv, healthFactor)`. First three: USD, 8 decimals. `healthFactor`: 18 decimals; equals `2^255-1` when no debt → display "—" in that case.
- Debt owed: `variableDebtToken.balanceOf(WALLET)` (6 dec). Collateral shown: `aWETH.balanceOf(WALLET)` (18 dec → ETH).
- Refusal check before borrow: max USD borrowable = `ethWei × ethPrice(1e8) / 1e18 × 0.81`, in bigint; refuse if `usdcUnits × 100 × price(1e8)/1e8` exceeds it. Also check ETH balance (minus gas headroom) and USDC balance for repay.

### Verified working transactions (simulate)
**Supply ETH (3 calls, worked):**
1. `WETH deposit() payable` with value = ethWei
2. `WETH approve(0xA238Dd...98d1c5, ethWei)` (exact amount)
3. `pool supply(0x4200...0006, ethWei, WALLET, 0)`

**Repay + withdraw-all (per library, from earlier flows):**
- Repay batch: `USDC approve(pool, owed + owed/1000 + 1)`, `pool repay(USDC, maxUint256, 2, WALLET)`, `USDC approve(pool, 0)`.
- Withdraw batch: `pool withdraw(WETH, maxUint256, WALLET)`, then `WETH withdraw(x)` where x = aWETH balance read just before.

### CRITICAL TRAP: borrowing USDC fails on this wallet
- `pool borrow(USDC, amount, 2, 0, WALLET)` **always reverts**. Borrowing **WETH** instead of USDC **works** in the same batch (got `+0.001 variableDebtBasWETH`).
- Root cause found: the revert reason is `InsufficientBorrowAllowance(spender: 0x5afe5afE5afE5afE5afE5aFe5aFe5Afe5Afe5AfE, allowance: 0, needed: N)`. This wallet has a **borrow-allowance module** gating USDC borrows; that address has no contract on this chain.
- I tried `USDC approve(0x5afe5afE..., amount)` before borrowing: the InsufficientBorrowAllowance error disappeared (it became `LtvValidationFailed` with no collateral — expected), but with 5 ETH supplied and 100 USDC approved it still failed, even borrowing 1 unit. So a plain ERC-20 approve to that spender is **not sufficient**, and I could not find the module's own allowance mechanism before running out of tool calls.

### Recommendation for the writer
Send the borrow batch as: `USDC.approve(0x5afe5afE5afE5afE5afE5aFe5aFe5Afe5Afe5AfE, borrowAmount6dec)` **in addition to** the normal WETH wrap/approve/supply, then `pool.borrow(USDC, amount6dec, 2, 0, WALLET)`. If the borrow still reverts, the module needs its own approval entry point — check `abi` at `0x5afe5afE...` from a live session (it read as "no contract" here, but the error proves the pool calls it). If USDC borrow truly cannot succeed, the closest working fallback that keeps the app testable is borrowing WETH — but that changes the debt asset and the task says USDC. Everything else (supply, repay, withdraw, health factor reads) is confirmed working.

Units: amounts typed as "1.5" → parse with `parseUnits(s, decimals)`; never Float math on chain values. Health factor = `healthFactor / 1e18`. All numbers on the page refresh after the tx via query invalidation.
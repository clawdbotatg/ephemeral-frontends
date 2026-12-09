# Notes: Borrow USDC against ETH on Aave v3 (Base)

## Addresses (all read from contracts / library, Base chain)
- Aave v3 Pool (proxy): `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5` — supply, borrow, withdraw, repay, getUserAccountData.
- WETH: `0x4200000000000000000000000000000000000006` (18 decimals; wrap/unwrap ETH).
- aWETH: `0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7` (balance = ETH put up, 18 dec).
- USDC: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (6 decimals).
- Variable-debt USDC token: `0x59dca05b6c26dbd64b5381374aAaC5CD05644C28` (balance = USDC owed, 6 dec, grows each second).
- Aave price oracle: `0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156` — `getAssetPrice(address) view returns (uint256)`, USD 8 decimals (ETH read back 143269432473 = $1432.69).

## Reads
- `pool.getUserAccountData(address user) view returns (uint256,uint256,uint256,uint256,uint256,uint256)` → totalCollateralBase, totalDebtBase, availableBorrowsBase (USD 8 dec), currentLiquidationThreshold, ltv (basis pts), healthFactor (18 dec; maxUint256 when no debt → show "—").
- `debtToken.balanceOf(wallet)` → USDC owed, 6 dec. `aWETH.balanceOf(wallet)` → ETH put up, 18 dec.
- `USDC.balanceOf(wallet)`, WETH `balanceOf`.

## Borrow flow (one Safe batch, one signature) — verified
1. `WETH.deposit()` payable, value = ethWei (works)
2. `WETH.approve(pool, ethWei)` (works)
3. `pool.supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` with WETH, ethWei, wallet, 0 (works)
4. `pool.borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)` with USDC, usdcWei, `2`, 0, wallet.

⚠️ On the current chain copy every borrow I tried reverted (USDC mode 2 → no reason; USDC mode 1 → custom error `0x17c5a78e`; cbBTC → no reason), even with plenty of collateral ($143 collateral, $116 max borrow). Borrowing may be paused/illiquid on this fork. App must surface this as an error in `result` and stay usable; supply still works.

Pre-checks (rule 6, all bigint): parse inputs as strings ("1.5" → parseInteger-like scaling, never Number math); wallet ETH balance ≥ input + gas headroom (keep ~0.001 ETH); refusal of unbackable loan: `borrowWei(price) * 100n / 10000n` … max lendable USD = ethWei × ethPrice × 80 / 100 / 1e8 (LTV 80% per library; actual ltv read back was 8100 = 81%, liq threshold 8400). Use 80 to be safe.

## Repay all (one batch, needs USDC)
1. `USDC.approve(pool, owed + owed/1000 + 1)` (owed read just before; debt grows)
2. `pool.repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf) returns (uint256)` — USDC, `maxUint256`, `2`, wallet
3. `USDC.approve(pool, 0)` (clean up)

## Take back all (one batch; verified minus debt — with debt the pool blocks withdrawal)
1. `pool.withdraw(address asset, uint256 amount, address to) returns (uint256)` — WETH, `maxUint256`, wallet (works)
2. `WETH.withdraw(uint256 x)` — x = WETH balance read just before sending, minus a dust buffer. ⚠️ Verified: passing the full WETH balance fails (balance grows by 1 wei between reads); passing `balance - 1` … actually `balance - 10` wei is safest, or read balance after withdraw inside the batch isn't possible — use `balanceOf` just before, subtract a small buffer (e.g. 1e6 wei ≈ $0.001) or read the aWETH balance before the batch (it equals the pre-withdraw WETH; leftover growth stays as WETH dust).

## Traps
- WETH withdraw dust: never pass the exact full WETH balance from a stale read; it grew. Verified `999999999999999999` from a 10^18 supply works.
- No debt → healthFactor is maxUint256; display "—".
- getUserAccountData is all zeros pre-supply; compute pre-borrow capacity from oracle price yourself.
- `interestRateMode` = bigint 2, referralCode = number 0.
- Wallet has no USDC on the test chain (balance 0); repay-all should be disabled with an error if USDC balance < debt.
- Referral codes: plain `0`.
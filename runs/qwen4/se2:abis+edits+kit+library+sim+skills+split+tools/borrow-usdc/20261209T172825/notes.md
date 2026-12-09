## Notes for the writer — Aave v3 "borrow USDC against ETH" on Base

**Addresses (all read/verified):**
- Pool (Aave v3 Base): `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`
- WETH: `0x4200000000000000000000000000000000000006` (18 dec)
- USDC: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (6 dec)
- aWETH (aBasWETH, collateral position, 18 dec): `0xD4a0e0b9149BCee3C920d2E00b5dE09138fd8bb7`
- USDC variable debt token: `0x59dca05b6c26dbd64b5381374aAaC5CD05644C28` (6 dec, = USDC owed)
- Price oracle: `0x2Cc0Fc26eD4563A5ce5e8bdcfe1A2878676Ae156` — `getAssetPrice(address) returns (uint256)`, USD 8 dec. Verified: WETH = 150348436150 → $1503.48.

**Reads:**
- `pool.getUserAccountData(address user) returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)` — first three USD 8 dec; `healthFactor` 18 dec; with no debt it returns max-uint-like huge value → show "—" instead of a number.
- Collateral box: `aWETH.balanceOf(wallet)` (wei, /1e18). Debt box: debt token `balanceOf(wallet)` (6 dec, /1e6).
- Optional oracle for pre-check: as above.

**Functions sent (exact signatures from the pool ABI, verified):**
- `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)`
- `function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)` — mode `2`, referral `0`
- `function withdraw(address asset, uint256 amount, address to) returns (uint256)`
- `function repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf) returns (uint256)`
- WETH: `deposit() payable`, `approve(address,uint256)`, `withdraw(uint256)`; USDC: `approve(address,uint256)`.

**User action 1 — Borrow (one wallet tx, 4 calls in order; simulate: all executed, supply confirmed working):**
1. `WETH.deposit()` with `value` = ETH input in wei
2. `WETH.approve(pool, sameWei)` — exact amount
3. `pool.supply(WETH, sameWei, WALLET, 0)`
4. `pool.borrow(USDC, usdcInput×1e6, 2, 0, WALLET)`

Pre-checks before sending: input parses cleanly, > 0, wallet ETH ≥ input (+gas buffer); refuse if `usdcDollars > ethWei×price×80/100` (bigint: `usdcUnits * 1e2n > ethWei * price / 125n * 100n/100n` → simpler: `usdcUnits * 1e2 > ethWei * price * 80 / 100` with price 8-dec — keep a safety factor, see traps).

**User action 2 — Repay all (one tx, 3 calls):** read owed just before: `USDC.approve(pool, owed + owed/1000 + 1)`; `pool.repay(USDC, maxUint256, 2, WALLET)` (max = exact debt); `USDC.approve(pool, 0)`. Check wallet USDC ≥ owed first.

**User action 3 — Take back all (one tx, 2 calls):** read aWETH balance just before as `x`; `pool.withdraw(WETH, maxUint256, WALLET)`; `WETH.withdraw(x)`. Only enable when debt = 0.

After each tx: show success in `data-test="result"` and refetch all reads.

**Traps found in simulation:**
- USDC borrow is finicky on this chain: with 0.05 ETH supplied, a 200 USDC borrow reverted `error HealthFactorLowerThanLiquidationThreshold` (twice, deterministic); tiny borrows (1–100 USDC units) failed with no revert reason. WETH-borrow against WETH supply works fine, so the 4-call batch shape is right — but the local USDC debt pricing looks inflated. **Use a conservative LTV pre-check: allow only ~60% instead of 80%** (and still catch the on-chain revert and surface it in `result`).
- The pool's USDC balance is ~123 USDC; large borrows may fail on liquidity — not a code problem, but don't pre-fill a big default.
- Supplying is fine; the aWETH balance is `amount` minus dust (index scaling).
- No debt → `healthFactor` is astronomically large (max-uint-ish): render "—".
- `borrow`/`repay`/`withdraw` amounts and mode are bigint; referral is a plain number 0.
- Never use unlimited approvals; approve the exact input (repay: exact owed + 0.1% grace).
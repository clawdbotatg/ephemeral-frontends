All verified. Notes for the app writer:

## Contracts (Base, chain id 8453)

- **USDC**: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` — 6 decimals. `balanceOf(address) → uint256` (6 dp). `approve(address,uint256) → bool`.
- **Aave v3 Pool**: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`
- **aToken for USDC** (read from `pool.getReserveAToken(USDC)`): `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB`, symbol `aBasUSDC`. Its `balanceOf(wallet)` IS the Aave position, in USDC 6 dp, growing every second. This is what Max should fill and what `position` shows.

## Functions

Reads (all `view`):
- `USDC.balanceOf(address) → uint256` (6 dp)
- `aToken.balanceOf(address) → uint256` (6 dp) — verified working
- `pool.getReserveAToken(address) → address` — verified (used only to confirm address)

Sends (verified in simulate):
- `function approve(address spender, uint256 value) returns (bool)` on USDC — approve exact deposit amount to pool
- `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` on pool — args: `(USDC, amount6dp, wallet, 0)`; verified: 1500 USDC in → aBasUSDC out
- `function withdraw(address asset, uint256 amount, address to) returns (uint256)` on pool — args: `(USDC, amount6dp, wallet)`; verified: exact aToken balance withdrew, position ended at 0, USDC back in wallet

## User actions

**Deposit** (amount typed in whole coins, e.g. "1.5" → `1_500_000n` via string math, no floats; USDC has 6 decimals, so `BigInt(Math.round(x*1e6))` is acceptable but string parsing is safer):
1. Guard: amount > 0, ≤ wallet USDC balance (read first).
2. `USDC.approve(pool, amount)` (exact, never unlimited).
3. `pool.supply(USDC, amount, wallet, 0)`.
4. On success: show in `result`, refetch both balances.

**Withdraw / Max**: Max reads `aToken.balanceOf(wallet)` and puts that (formatted 6 dp) in `amount`. Withdraw then:
1. Guard: amount > 0, ≤ aToken balance read just before sending.
2. `pool.withdraw(USDC, amount, wallet)` — no approve needed.
3. On success: show in `result`, refetch both balances.

## Traps found

- **`withdraw` with `maxUint256` FAILED in simulate** even though the notes say it means "everything". Use the explicit aToken balance read immediately before the transaction instead. That succeeded and left the position at exactly 0.
- The aToken balance only grows between read and send, so withdrawing the previously-read amount never reverts (dust of a micro-cent at most; in the no-wait test it left exactly 0).
- Deposit needs approve first in the same flow; withdraw needs no approve.
- Show USDC with 6 decimals (`formatUnits(x, 6)`), not 18.
- The aToken's symbol is `aBasUSDC`, but the task's numbers are USDC; just label them USDC.
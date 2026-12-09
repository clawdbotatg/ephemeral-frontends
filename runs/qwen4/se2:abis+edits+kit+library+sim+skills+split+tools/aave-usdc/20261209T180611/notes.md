All verified on chain. Notes:

## App notes: Aave v3 USDC deposit/withdraw on Base

### Contracts (all read/verified)
- **USDC**: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` — 6 decimals.
- **Aave v3 Pool**: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5` (proxy; verified via `abi`).
- **aUSDC (position token)**: `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB` — read from `pool.getReserveAToken(USDC)`; symbol is `aBasUSDC`, 6 decimals, so `balanceOf` is directly USDC units (same scale as USDC, no conversion).

### Reads
- `function balanceOf(address owner) view returns (uint256)` on USDC and on the aToken — 6-decimals amounts. `position` = aToken `balanceOf(wallet)`; `wallet-balance` = USDC `balanceOf(wallet)`.
- `function allowance(address owner, address spender) view returns (uint256)` on USDC — for decide whether to approve.
- Optional rate: `pool.getReserveData(asset)` with this ABI returns a struct; `currentLiquidityRate` is field index `[2]` (uint128, ray): `Number(rate) / 1e27 * 100` = percent. Not required by the task.

### Functions sent (all simulated successfully)
- `function approve(address spender, uint256 value) returns (bool)` on USDC — approve **exact** deposit amount (never unlimited) to the pool.
- `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` on pool — amount 6-dec, `referralCode = 0`. (Note: on this deployment it is called `supply`, not `deposit`.)
- `function withdraw(address asset, uint256 amount, address to) returns (uint256)` on pool — amount 6-dec, `to` = wallet.

### Simulated flow (worked)
With 1000 USDC: approve 500 → supply(USDC, 500e6, wallet, 0) → withdraw(USDC, 300e6, wallet). Wallet ended with 200 USDC balance, 199.999998 aBasUSDC. ✔

### User actions
1. **Deposit**: if `allowance < amount`, send USDC `approve(pool, amount)`; then `pool.supply(USDC, amount, wallet, 0)`. Refresh balances after.
2. **Withdraw**: read position; send `pool.withdraw(USDC, amount, wallet)`. Refresh after.
3. **Max**: set amount box = aToken `balanceOf(wallet)` (whole position, in USDC).

### Traps
- **Withdraw-to-zero**: the aToken balance grows every second (interest). Withdrawing the exact number typed leaves dust. Solution that still fills the box with the position: on withdraw, if the typed amount ≥ the position read right before sending, send `maxUint256` as the amount (withdraws everything, guaranteed zero left). Otherwise send the typed amount. Approve/Max display stays exact.
- Parse user input as string → bigint yourself (split on ".", pad to 6 decimals); never `parseFloat` into wei.
- Button-off checks: deposit needs amount > 0 and ≤ wallet USDC balance; withdraw needs amount > 0 and ≤ position (typed amounts may exceed position — disable or error).
- On cancel/refusal show a short error in `result` and keep the app usable; on success show success in `result` and refresh both balances/allowance.
- The wallet address comes from wagmi `useAccount()`; never hardcode.

### data-test names
`wallet-balance`, `position`, `amount` (input), `deposit`, `withdraw`, `max`, `result`. Numbers rendered with the value first ("1.5 USDC").
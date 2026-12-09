All verified with tools. Notes for the app writer:

## Contracts (Base, chain 8453)
- **USDC**: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` — 6 decimals (verified `decimals()` = 6)
- **Aave v3 Pool**: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5` (proxy over L2PoolInstance; call functions on the proxy address)
- **aUSDC / position token**: `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB` (shown as "aBasUSDC"; `balanceOf(wallet)` = position in USDC with 6 decimals)

## Reads (wagmi)
- `function balanceOf(address) view returns (uint256)` on USDC and on aUSDC — 6 decimals, wallet = Safe address.
- Optional APY: `function getReserveData(address) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))` on the pool; field `[2]` = currentLiquidityRate in ray: `Number(rate)/1e27*100` = percent. (Verified this ABI shape exists; the aToken address is field `[8]`.)

## Transactions (all simulated successfully)
**Deposit** (two wallet requests, or one batch of two calls):
1. `USDC.approve(pool, amount)` — `function approve(address spender, uint256 value) returns (bool)`, exact amount only
2. `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` — asset = USDC, onBehalfOf = wallet, referralCode = 0

Simulated: 5 USDC wallet, approved 1.000000, supplied 1.000000 → wallet −1 USDC, aUSDC +999999 (6 dp). ✔

**Withdraw** (one request, one call):
- `function withdraw(address asset, uint256 amount, address to) returns (uint256)` — asset = USDC, to = wallet
- Simulated partial: withdraw 0.400000 works ✔
- Simulated full: amount = `maxUint256` works and aUSDC balance ends at exactly 0 ✔

## Max button / withdraw-everything
Max fills the box with the **aUSDC position** (6 dp, formatted). On withdraw: if the entered amount ≥ current position, send `maxUint256` (viem `maxUint256` / 0xffff...f) so nothing is left — the position grows with interest, so a typed number would leave dust. This satisfies "withdrawing that must leave nothing behind" (verified: ends at 0).

## Traps
- USDC has **6 decimals**: never use `parseEther`; use `parseUnits(x, 6)`. Parse user input with `parseUnits`, never floats; validate with `parseUnits` in try/catch.
- Deposit needs approve first with the **exact** amount (no unlimited). Re-approve each deposit.
- `supply`/`withdraw` take no return value to show; success = tx receipt status.
- After each tx: invalidate/refetch `balanceOf` for both USDC and aUSDC.
- Guard buttons: deposit disabled unless parsed amount > 0 and ≤ wallet USDC balance; withdraw disabled unless parsed amount > 0 and ≤ position (or use Max).
- On user rejection (`UserRejectedRequestError`) show the message in `result` and keep the page usable.

## data-test names
`wallet-balance` (USDC balanceOf, number first, e.g. "5 USDC"), `position` (aUSDC balanceOf), `amount` (input), `deposit`, `withdraw`, `max`, `result`.
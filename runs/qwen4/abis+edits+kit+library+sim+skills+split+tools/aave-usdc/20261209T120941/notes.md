# Notes for the app author

## Chain: Base (8453). All reads/sends verified on chain.

## Addresses
- USDC: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` — 6 decimals (confirmed via `balanceOf(WALLET)`).
- Aave v3 Pool: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5` (proxy).
- aUSDC position token: `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB` (confirmed via `pool.getReserveAToken(USDC)`). Its `balanceOf` is the position, in USDC with 6 decimals, growing each second. Simulate showed it minting as `aBasUSDC`, still 6 decimals (1000000000 in → 999.999999 out of a partial withdraw).

## Functions (verified signatures from the pool ABI)
Reads:
- `function balanceOf(address) view returns (uint256)` on USDC → wallet USDC balance, 6 decimals.
- `function balanceOf(address) view returns (uint256)` on aUSDC → Aave position, 6 decimals.

Sends (all args confirmed working in simulate):
- `function approve(address spender, uint256 value) returns (bool)` on USDC — spender = pool, value = exact deposit amount (6-dec integer).
- `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` on pool — asset = USDC, onBehalfOf = wallet, referralCode = 0.
- `function withdraw(address asset, uint256 amount, address to) returns (uint256)` on pool — amount = typed amount in 6-dec units, or `maxUint256` (0x...ff) to exit everything.

## User actions
**Deposit** (one Safe batch):
1. `USDC.approve(pool, amount)`
2. `pool.supply(USDC, amount, WALLET, 0)`
Simulated with 1000 USDC → 999.999999 aBasUSDC minted, USDC balance 0. Works.

**Withdraw (typed amount ≤ position)**: single call `pool.withdraw(USDC, amount, WALLET)`. No approval needed.

**Max**: button fills the input with the aUSDC `balanceOf(WALLET)` (6-dec value formatted, e.g. "1.5"). Withdraw with that exact typed amount is fine because the user reads it fresh; but if withdrawing the max, safer to send `maxUint256`. **Withdraw everything must leave nothing**: simulate proved a typed amount equal to the pre-read balance leaves 0.000001 dust behind (position grows), and amount `0` reverts with `InvalidAmount`. So: when the typed amount equals the current position (or a "withdraw all" is chosen), send amount = `maxUint256`; simulate with approve+supply+withdraw(maxUint) left aUSDC = 0 exactly.

## Traps
- USDC has 6 decimals — never 18. Convert user input by string math: split on ".", pad/trim fraction to 6 digits, no floats, use BigInt.
- `pool.withdraw` with amount 0 reverts (`InvalidAmount`) — disable Withdraw when amount ≤ 0.
- Disable Deposit unless wallet USDC balance ≥ amount; disable Withdraw unless aUSDC balance ≥ amount (unless using maxUint for full exit).
- Approve only the exact amount. If the user deposits twice without resetting, approve overwrites with the new exact amount, which is fine.
- Refresh both balances after the transaction lands (and consider polling the position; it grows with interest).
- Wallet address and chain come from the Safe Apps SDK; no `window.ethereum`. One batch per button click via `safeAppsSdk.tx.sendTransactions`.
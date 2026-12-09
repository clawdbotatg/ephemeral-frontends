Notes for the app writer (all verified with the `read`/`simulate` tools on Base):

## Contracts (Base, chainId 8453)
- **USDC**: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` — ERC-20, **6 decimals**.
- **Aave v3 Pool**: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`.
- **aUSDC** (position token; `balanceOf` = position in USDC units, 6 decimals, grows with interest): `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB`.

Reads (both confirmed working with the test wallet):
- `function balanceOf(address) view returns (uint256)` on USDC → wallet USDC balance, 6 decimals.
- `function balanceOf(address) view returns (uint256)` on aUSDC → Aave position, 6 decimals.

## Functions the app sends
- USDC: `function approve(address spender, uint256 value) returns (bool)` — exact amount, never unlimited.
- Pool: `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` — `referralCode` = `0`, `onBehalfOf` = wallet address.
- Pool: `function withdraw(address asset, uint256 amount, address to)` — `to` = wallet address.

## User actions (both simulated successfully)
**Deposit (one batch of 2, one signature):**
1. `USDC.approve(pool, amount)` with the exact typed amount in 6-decimal units.
2. `pool.supply(USDC, amount, wallet, 0)` — same amount.
Simulated: with 2 USDC, approve 1.5 + supply 1.5 worked; wallet kept 1 USDC, aUSDC balance became 1499999 (6dp).

**Withdraw some (one call, no approve needed):**
- `pool.withdraw(USDC, amount, wallet)` — worked; wallet USDC increased by that amount.

**Max / withdraw all:** fill the amount box with the aUSDC position (formatted from `aUSDC.balanceOf`), and Withdraw sends `pool.withdraw(USDC, maxUint256, wallet)` (viem `maxUint256`) so nothing is left behind. Simulated: after supplying 2 USDC, `withdraw(USDC, maxUint256, wallet)` worked and aUSDC balance ended at exactly `0`; wallet USDC went to 1999999 (the extra 1 unit is accrued interest that stays in the wallet — that is fine, "nothing behind" refers to the position). Note: Max should fill the box with the position, but when the typed amount equals the full position (or the Max path is used) send `maxUint256`; simplest correct approach: the Max button sets both the box text and flags "withdraw-all" so Withdraw uses `maxUint256`.

## Traps
- USDC has 6 decimals — parse the typed decimal string with integer math only (e.g. viem `parseUnits` on the string); never `Number()`/floats into the transaction args.
- Position grows every second; a typed "withdraw whole position" would revert or leave dust — use `maxUint256` for the Max path.
- Wallet is a Safe: get address via Safe Apps SDK; the test wallet started with 0 USDC and 0 aUSDC, so validate before sending (deposit needs typed ≤ USDC balance; withdraw needs typed ≤ position, or use the max path).
- `approve` return value is bool; the pool calls return nothing.
- After a batch lands, re-query both `balanceOf`s (invalidate react-query).
- Deposit button off + short error when amount empty/invalid/> wallet balance; Withdraw off when amount > position (and not the max path).
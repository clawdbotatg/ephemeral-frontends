Notes for the app writer (all verified with tools on Base):

## Contracts

- **USDC (Base, 6 decimals):** `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`
- **Aave v3 Pool:** `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`
- **aUSDC / aBasUSDC (position token):** `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB` — its `balanceOf` is the position in USDC units (6 decimals), growing with interest.

## Reads (wagmi, no writes)

- `function balanceOf(address) view returns (uint256)` on USDC → wallet's USDC, 6 decimals.
- `function balanceOf(address) view returns (uint256)` on aUSDC → the position, 6 decimals.
- Optional APY: `function getReserveData(address) view returns (...)` on the pool; `currentLiquidityRate` is field index 2 (uint128, ray): `Number(rate)/1e27` = fraction.

## Sends (signatures verified against the live pool ABI)

- `function approve(address spender, uint256 value) returns (bool)` on USDC — approve the **exact** deposit amount to the pool. Never unlimited.
- `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` on pool — `asset` = USDC, `amount` 6-dec, `onBehalfOf` = wallet address, `referralCode` = 0.
- `function withdraw(address asset, uint256 amount, address to) returns (uint256)` on pool — `asset` = USDC, `amount` 6-dec, `to` = wallet. Use `maxUint256` (viem) as amount to withdraw the whole position — verified it leaves aUSDC balance at exactly 0 and returns all USDC (typed numbers leave dust because the position grows).

## User actions (all simulated successfully)

**Deposit (2 calls, can be one batch):**
1. `USDC.approve(pool, amount)` — exact typed amount, e.g. 500 USDC = `500000000`.
2. `pool.supply(USDC, amount, wallet, 0)`.
Simulated with 1000 USDC given: −500 USDC, +499.999999 aUSDC (mint is slightly less than sent, fine).

**Withdraw (1 call, no approval needed):**
1. `pool.withdraw(USDC, amountOrMax, wallet)`.
Simulated after a deposit: aUSDC balance ends at 0, USDC back in wallet. Withdraw max (`maxUint256`) also verified: leaves nothing behind.

## UI checks before sending (rule 6)

- Parse amount with bigint math only: whole coins → units via `BigInt(parts[0]) * 10n**6n + BigInt(frac padded to 6)`. Reject >6 decimals or empty input.
- Deposit: amount ≤ USDC wallet balance, amount > 0.
- Withdraw: amount ≤ aUSDC position (typed amounts); if the user hits Max, fill the box with the whole aUSDC balance string and withdraw maxUint256 (or that typed amount — both work; prefer maxUint256 for "leave nothing behind").

## Traps

- Test wallet in `simulate` starts with 0 USDC — the first supply attempt failed with "transfer amount exceeds balance" until USDC was given. The app must check balance and disable the button.
- After approve+supply, wallet USDC balance read is 6-dec (500000000 = 500 USDC).
- `withdraw` with `maxUint256` is the correct "withdraw everything" call on Aave; do not compute the balance yourself (it grows).
- On cancel/refusal show error in `data-test="result"`; refetch balances after each tx (`useQuery` invalidation / `refetch`).
- data-test names: `wallet-balance`, `position`, `amount`, `deposit`, `withdraw`, `max`, `result`. Number elements must start with the number ("1.5 USDC" — it's USDC, not ETH).
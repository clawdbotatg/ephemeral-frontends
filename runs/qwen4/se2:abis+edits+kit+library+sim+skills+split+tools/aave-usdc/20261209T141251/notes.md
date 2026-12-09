All checks done. Notes:

```tsx
// NOTES for the app author — Aave v3 USDC deposit/withdraw on Base

## Contracts (all verified, read via tools)
- USDC (Base, 6 decimals): 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913
- Aave v3 Pool (proxy): 0xA238Dd80C259a72e81d7e4664a9801593F98d1c5
- aUSDC (position token): 0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB — balanceOf(wallet) = USDC value of the position, 6 decimals, grows with interest.

## Reads (wagmi / viem, all confirmed live)
- USDC: `function balanceOf(address) view returns (uint256)` — 6 decimals. Wallet balance.
- USDC: `function decimals() view returns (uint8)` → 6 (checked in library).
- aUSDC: `function balanceOf(address) view returns (uint256)` — 6 decimals. The `position` number.
- Optional APY: pool `function getReserveData(address) view returns (...)` — with the deployed ABI the
  currentLiquidityRate is the 3rd tuple field (index 2, uint128, ray: Number(rate)/1e27 = fraction).
  Easier: pool `function getVirtualUnderlyingBalance(address asset) view returns (uint128)` — not needed.

## Transactions (both flows simulated successfully)
Deposit = two calls (one user action → one wallet request, i.e. a Safe batch / multicall of these two):
1. `function approve(address spender, uint256 value) returns (bool)` on USDC
   spender = pool, value = EXACT parsed amount (6 decimals, e.g. "5" → 5000000n). Never max.
2. `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` on pool
   asset = USDC, amount = same, onBehalfOf = wallet address, referralCode = 0.

Withdraw = one call:
- `function withdraw(address asset, uint256 amount, address to) returns (uint256)` on pool
  asset = USDC, to = wallet address.
  Amount from the box, or amount = 115792089237316195423570985008687907853269984665640564039457584007913129639935n
  (maxUint256) to take everything.

Simulate result (start 1000 USDC): approve(500e6) → supply(500e6, wallet) → withdraw(USDC, maxUint256, wallet)
all worked; afterwards aUSDC balanceOf = 0 and USDC back in wallet. Nothing else moved.

## UI rules
- Amount input: whole/decimal USDC, parse to bigint yourself, e.g.
  parse units by splitting on "." — "1.5" → 1_500000n; reject more than 6 decimals, non-numerics, 0.
  Do NOT use parseFloat / Number() for the on-chain value.
- Buttons off when: amount invalid/0; Deposit when amount > wallet USDC balance;
  Withdraw when amount > aUSDC position.
- Max button: fill box with aUSDC position formatted to 6-decimal string (bigint math:
  whole = pos/10n**6n, frac padded from pos%10n**6n — never Number()).
- After success: refetch both balances (invalidate queries) and show success in `result`.
- On user rejection/error: short message in `result`, page stays usable.

## data-test names
wallet-balance (USDC balanceOf, e.g. "1,000.00 USDC" — number first), position (aUSDC balanceOf),
amount (the input), deposit, withdraw, max buttons, result (success/error text).

## Traps
- USDC has 6 decimals on Base; aUSDC balance also 6 decimals.
- Approve exact amount only; Safe batches approve+supply together so both land or neither.
- Use maxUint256 for "withdraw all" — a typed number leaves dust because the position grows every second.
- Pool is a proxy; call it at 0xA238...c5, functions confirmed present (supply, withdraw, approve path via USDC).
```
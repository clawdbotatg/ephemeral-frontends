# Notes for the app writer

## Contracts (Ethereum mainnet, all verified)
- **USDS**: `0xdC035D45d973E3EC169d2276DDab16f1e407384F` — ERC-20, **18 decimals**. Read `balanceOf(wallet)` for `wallet-balance`; read it back after transactions.
- **sUSDS**: `0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD` — ERC-4626 vault (proxy) over USDS, **18 decimals**. I confirmed `asset()` returns the USDS address above.

## Reads (all confirmed on chain)
- `function balanceOf(address) view returns (uint256)` — sUSDS shares (18 dec).
- `function maxWithdraw(address owner) view returns (uint256)` — USDS the wallet could take out (18 dec, wei). Use this for `position`.
- `function ssr() view returns (uint256)` — growth factor per second, **ray (1e27)**. Live value: `1000000001182641576793209935` ≈ 1.0000000012/s → about **3.87 %/yr**. Convert for `rate` (compounding, do NOT use the linear sum):
  `(Math.exp(Math.log(Number(ssr) / 1e27) * 31_536_000) - 1) * 100` — show e.g. "3.87" with a "%" suffix.
- USDS `balanceOf` from the USDS contract for the wallet balance.

## Functions the app sends (all simulated successfully)
- `function approve(address spender, uint256 value) returns (bool)` on USDS — spender = sUSDS, value = exact amount in wei. Never unlimited.
- `function deposit(uint256 assets, address receiver) returns (uint256 shares)` on sUSDS.
- `function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)` on sUSDS.
- `function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)` on sUSDS.

## User actions (call order verified in simulate)
**Deposit "A" USDS** (batch of 2, one wallet request):
1. `USDS.approve(sUSDS, wei(A))`
2. `sUSDS.deposit(wei(A), wallet)` — receiver = wallet.

**Withdraw typed amount A** (single call, no approval needed):
- `sUSDS.withdraw(wei(A), wallet, wallet)`.

**Max button** (`max`): fill the amount input with `maxWithdraw(wallet)` formatted to 18 decimals, then Withdraw. To avoid dust, when the typed amount equals the maxWithdraw that was read, send instead:
- `sUSDS.redeem(shares, wallet, wallet)` with `shares = sUSDS.balanceOf(wallet)`. Keep a flag "Max was pressed"; clear it when the input is edited. Verified: after deposit + redeem, position is exactly 0.

## Simulations seen working (wallet had 5 USDS)
- approve 1 USDS + deposit 1 USDS → +0.893494 sUSDS, maxWithdraw = 999999999999999999 wei.
- then redeem(all shares) → back to 5 USDS minus 1 wei of interest, position 0.
- deposit 1 then withdraw(0.5 USDS) → 0.5 USDS back, position 0.499999999999999998.

## Traps
- Both tokens are 18 decimals, so parsing "1.5" is `BigInt` on shifted string (`1.5` → `"1500000000000000000"`); never `parseFloat` amounts. `formatUnits(x, 18)` for display.
- Max: `withdraw(maxWithdraw)` leaves dust because interest grows; use `redeem(shares)` for the Max flow (library note and simulation both confirm).
- Rate compounding: use the exp formula above; the linear per-second sum understates (3.73 vs 3.80 in the library's example).
- sUSDS is a proxy — call the proxy address `0xa393…fbD`, it forwards fine.
- Approve exactly the amount being deposited, each deposit (or reuse a leftover allowance if ≥ amount, but exact-amount approval is safest).
- After each tx lands, refetch: USDS balance, sUSDS balance, maxWithdraw, ssr.

## data-test names
`wallet-balance` (USDS balance number first), `position` (maxWithdraw, number first, e.g. "1.000000 USDS"), `rate` (e.g. "3.87 %"), `amount` (input), `deposit`, `withdraw`, `max` (button), `result` (success/error text).

Button gating: deposit disabled unless amount > 0 and ≤ USDS balance; withdraw disabled unless amount > 0 and ≤ position; max fills with position; show short errors and clear the result on cancel/failure.
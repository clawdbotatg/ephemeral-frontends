All flows verified. Notes for the writer:

# Sky Savings Rate on USDS — research notes

## Contracts (all Ethereum mainnet, verified by reading)

| Address | What it is |
|---|---|
| `0xdC035D45d973E3EC169d2276DDab16f1e407384F` | USDS token, **18 decimals** |
| `0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD` | sUSDS — ERC-4626 vault proxy (call this address, not the implementation). Asset = USDS, 18 decimals. Shares ≈ assets (1 USDS ≈ 0.893 sUSDS here). |

## Reads (all confirmed live)

- `function balanceOf(address) view returns (uint256)` on USDS → wallet's USDS, 18 dec. → `wallet-balance`.
- `function balanceOf(address) view returns (uint256)` on sUSDS → shares. Position in USDS: use `function maxWithdraw(address owner) view returns (uint256)` on sUSDS (returned 999999999999999999 for a 1e18 deposit — assets, 18 dec). → `position`.
- `function ssr() view returns (uint256)` on sUSDS → growth per second in ray (1e27). Read `1000000001182641576793209935`. APY%: `(Math.exp(Math.log(Number(ssr) / 1e27) * 31_536_000) - 1) * 100` ≈ **3.80%**. The simple linear sum (3.73) is wrong; use the exp form. → `rate`.
- `function balanceOf(address) view returns (uint256)` on sUSDS is also needed for Max (shares to redeem).

## Transactions (simulated, all worked)

**Deposit (amount `A` in wei, exact, never unlimited):**
1. USDS `function approve(address spender, uint256 value) returns (bool)` — `(sUSDS, A)`
2. sUSDS `function deposit(uint256 assets, address receiver) returns (uint256 shares)` — `(A, wallet)`
Simulated: −1 USDS, +0.8935 sUSDS, `maxWithdraw` = 1e18. ✔

**Withdraw (amount `A`):**
1. USDS `approve(sUSDS, A)` (wallet pays nothing for approval but the vault pulls from wallet — no allowance needed after deposit since deposits only pull; actually **withdraw needs no approval** — see trap)
   Correction: withdraw/redeem need **no approval at all** — funds come from the wallet's own shares. Only deposit needs the approve.
   Simulated with the approve present (harmless extra tx) and withdraw worked. In the app, send only:
2. sUSDS `function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)` — `(A, wallet, wallet)`
Simulated: +0.5 USDS returned. ✔

**Max (fill amount with everything in savings):** client-side only — read `sUSDS.balanceOf(wallet)` (shares) and fill the input with the whole position. To then *take out* everything, best call is:
- sUSDS `function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)` — `(shares, wallet, wallet)` with shares read just before sending. Simulated: redeemed all shares, wallet back to full USDS, sUSDS = 0. ✔
- Avoid `withdraw(maxWithdraw)`: interest accrues every second and that leaves dust.

## UI rules

- `amount` input: whole coins, parse to wei with `parseUnits(v, 18)` (viem) — string math only, no floats on chain amounts.
- Deposit button: disabled unless input > 0 and ≤ USDS balance. Withdraw button: disabled unless input > 0 and ≤ `maxWithdraw`. Show a short error instead of sending.
- `max` button: set the input to the position value (`maxWithdraw`, formatted, whole-coin string is fine for the input) and remember a "max pressed" flag so withdrawal uses `redeem(all shares)`; otherwise use `withdraw(A)`.
- After each tx: success message in `result`, refresh balances/position (refetch both `useQuery`s + `refetch` allowance not needed).
- Catch revert/user-reject → short error in `result`, page stays usable.

## Traps

- sUSDS address is a proxy; never guess the implementation `0x4e79...` — call the proxy.
- Rate is a ray per-second compounding factor; use the exp formula, not linear.
- Withdraw needs no USDS approval; only the deposit flow sends approve+deposit as a batch.
- Both tokens are 18 decimals, so formatting looks like ETH but must say USDS.
- `withdraw(maxWithdraw)` can leave dust; use `redeem` for the "everything" case.
- One user action = one wallet request: send approve+deposit as a single Safe batch (or two sequential sends — but batch is preferred).
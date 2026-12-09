Verified everything with tools. Notes below.

```
## Contracts (Ethereum mainnet, chain id 1)

- USDS: 0xdC035D45d973E3EC169d2276DDab16f1e407384F — ERC-20, 18 decimals.
- sUSDS: 0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD — proxy (impl 0x4e7991e5c547ce825bdeb665ee14a3274f9f61e0). Call the proxy address.
  ERC-4626 vault over USDS. `asset()` returned 0xdC035D45d973E3EC169d2276DDab16f1e407384F (checked).
  Its own `decimals()` may differ from 18 (share decimals) — never show sUSDS share amounts as USDS.

## Reads (all checked live)

- `function balanceOf(address) view returns (uint256)` on USDS — wallet's USDS, 18 decimals. → `wallet-balance`
  (live value for the test wallet: 0)
- `function maxWithdraw(address owner) view returns (uint256)` on sUSDS — USDS the wallet could take out now, 18 decimals. → `position` and the `max` button (fills the input).
  (live: 0)
- `function ssr() view returns (uint256)` on sUSDS — Sky Savings Rate, a per-second growth factor in ray (1e27).
  Live: 1000000001182641576793209935.
  → `rate`: percent a year = (Math.exp(Math.log(Number(ssr) / 1e27) * 31_536_000) - 1) * 100 → 3.80.
  Do NOT use the simple (ssr - 1e27) * 31_536_000 * 100 (gives 3.73, wrong for a compounding rate).
- Optional: `function balanceOf(address)` on sUSDS = shares (not coins); `convertToAssets(uint256)`.

## Functions sent (all three simulated OK in this order, with 1000 USDS given to the wallet)

Deposit (batch: approve then deposit):
1. USDS `function approve(address spender, uint256 value) returns (bool)`
   args: (0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD, exact amount in wei, e.g. 1e18 for "1")
2. sUSDS `function deposit(uint256 assets, address receiver) returns (uint256 shares)`
   args: (same exact amount in wei, WALLET). Two-arg overload exists — use it.
Simulate result: works. Wallet: 1000 → 999.5 USDS after also withdrawing 0.5.

Withdraw some:
3. sUSDS `function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)`
   args: (amount in wei, WALLET, WALLET). Works. Withdrawing 0.5 left maxWithdraw = 499999999999999998 (2 wei dust).

There is no separate "max" transaction: the `max` button just reads `maxWithdraw(WALLET)` and formats it into the amount input (e.g. to 18 decimals, trimmed), then the user presses withdraw. Nothing extra is sent.

## Amount handling / validation

- Input is whole coins, possibly decimal ("1.5"). Parse to a decimal string, never `parseFloat` into wei: use viem `parseUnits(text, 18)`.
- Deposit enabled only when: input parses > 0, `usdsBalance >= amount`.
- Withdraw enabled only when: input parses > 0, `maxWithdraw >= amount`, and amount > 0.
- Show short inline error text; disable the button otherwise.

## Traps

- USDS has 18 decimals; do not assume 6.
- sUSDS share decimals ≠ USDS decimals; all displayed amounts must come from USDS-side reads (`balanceOf` on USDS, `maxWithdraw`, `previewWithdraw`), not share balances.
- `ssr()` is per-second, in ray, and compounds — use the exp formula above for the annual percent.
- The wallet is a Safe: one user action = one request. Use a Safe transaction batch (two calls) for deposit, a single call for withdraw; if sending plain, approve and deposit must still be one user action (batch).
- Test wallet currently holds 0 USDS and 0 sUSDS: `wallet-balance` should render "0", `position` "0", `rate` "3.80" — the app must render these zeros without errors and with deposit/withdraw disabled.
- After a transaction lands, refresh `balanceOf`, `maxWithdraw` and `ssr` (invalidate the queries) and set `result` to a success string.
```
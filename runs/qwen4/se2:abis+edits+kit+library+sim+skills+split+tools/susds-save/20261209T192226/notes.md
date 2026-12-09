# Notes: Sky USDS savings (sUSDS) on Ethereum mainnet

## Contracts (all verified with `read`/`abi`)
- **USDS** `0xdC035D45d973E3EC169d2276DDab16f1e407384F` — ERC-20, symbol "USDS", **18 decimals** (checked `symbol()`, `decimals()`). Wallet balance: `balanceOf(address) → uint256` (18 dec).
- **sUSDS (the savings vault)** `0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD` — proxy; implementation `0x4e7991e5c547ce825bdeb665ee14a3274f9f61e0` (name "SUsds"). ERC-4626: `asset()` = USDS, `decimals()` = 18, same as asset. Rate: **`ssr() → uint256`** ray (read live: `1000000001182641576793209935`). Position: `balanceOf(addr)` shares → `convertToAssets(shares) → uint256` (USDS wei) or `maxWithdraw(owner) → uint256` for "what it could take out".
- **UsdsJoin** `0x3C0f895007CA717Aa01c8693e59DF1e8C3777FEB` (read via `sUSDS.usdsJoin()`) — `join(address usr, uint256 wad)`, `exit(address usr, uint256 wad)`, `dai()`, `usds()`, `vat()`. No `wards` on join.

## Rate (`data-test="rate"`)
`ssr()` is a per-second ray factor ≈ 1.00000000118. Annual percent ≈ `(ssr - 1e18) * 31_536_000 / 1e18 * 100` ≈ **3.73%**. Compute in bigint: `rateBps = Number((ssr - 10n**18n) * 31_536_000n / 10n**16n) / 100`. There is no `savingsRate()` (it reverts).

## Transactions — what worked and what didn't (simulate)
- Plain ERC-4626 path **FAILS**: `USDS.approve(sUSDS, x)` works, but `sUSDS.deposit(x, wallet)` reverts when sent (no revert reason shown; wards check on the caller fails — `sUSDS.vault`-style wards are 0 for the wallet). Waiting 120 s did not help.
- Join path, partial: `USDS.approve(join, x)` → **works**; `join.join(wallet, x)` → **works** (moves USDS into the Sky system, wallet −1 USDS). But then `sUSDS.mint(shares, wallet)` and `sUSDS.deposit` both revert with `Usds/insufficient-allowance`, even with `USDS.approve(sUSDS, x)` done in the same batch just before mint. Post-sim `allowance` reads came back 0 for both spenders, so something in this test chain resets/consumes the approval — the withdraw side (sUSDS pulling USDS from the user) is where it breaks.

**Unresolved: I never saw a deposit complete.** Things the writer should still try (each cheap to simulate): (a) `USDS.approve(sUSDS, exactAmount)` then `sUSDS.mint(shares, wallet)` where `shares = convertToShares(amount)` in one batch; (b) approve exactly and call `deposit` (not mint) with the *same* spender approval; (c) if the Safe supports batches, put approve+join+mint in ONE Safe transaction batch (simulate tool runs them as separate txs — the wallet may behave differently); (d) check whether sUSDS requires the depositor be `rely`'d (wards) — likely the real blocker; if so, plain users cannot deposit on this chain and the app should show a clear error for deposit but still do withdraws.

- **Withdraw path (not yet simulated to completion, but structurally the safe direction)**: `sUSDS.redeem(shares, receiver, owner)` for "take everything" with shares = `balanceOf(wallet)` read right before, or `sUSDS.withdraw(assets, receiver, owner)`. `redeem` sends USDS out via join.exit — no user allowance needed, so it should work where deposit fails. **Simulate this before shipping.**

## Reads for the page
- `wallet-balance`: `USDS.balanceOf(wallet)` — 18 dec, format via `formatUnits(v, 18)`.
- `position`: `sUSDS.maxWithdraw(wallet)` (or `convertToAssets(balanceOf(wallet))`) — 18 dec.
- `rate`: `sUSDS.ssr()` as above.

## Traps
- USDS and sUSDS shares are **18 decimals**, not 6. Never assume 6.
- `savingsRate()` does not exist; only `ssr()`.
- Direct `deposit()` into the vault reverts on this chain; do not ship it without a passing simulate.
- Amount input is whole coins; parse with `parseUnits(str, 18)` — bigint only.
- Approve exact amounts (join gets exactly the deposit amount), never unlimited.
- Test names: `wallet-balance`, `position`, `rate`, `amount`, `deposit`, `withdraw`, `max`, `result`.

**Bottom line for the writer:** rate read and both balance reads are confirmed. The deposit flow is NOT confirmed working — the join converts fine but mint/deposit revert on allowance/wards. Verify withdraw via `redeem`/`withdraw` and retry the mint batch; if deposit still fails in simulate, ship withdraw+rate and surface a clear `result` error for deposit.
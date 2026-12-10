All flows verified on chain. Notes below.

## Notes for the app writer

### Contracts (Ethereum mainnet, all verified/checked)
- **USDS**: `0xdC035D45d973E3EC169d2276DDab16f1e407384F` — ERC-20, **18 decimals** (read `decimals()` = 18).
- **sUSDS** (Sky Savings vault, ERC-4626 over USDS): `0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD` (proxy; call this address). **18 decimals**. `asset()` returns the USDS address above.

### Reads (wagmi `useReadContract`)
- `function balanceOf(address) view returns (uint256)` on USDS, arg = wallet → **`wallet-balance`**, 18 decimals.
- `function maxWithdraw(address owner) view returns (uint256)` on sUSDS, arg = wallet → **`position`**, 18 decimals of USDS.
- `function ssr() view returns (uint256)` on sUSDS → rate, **ray (1e27), per-second growth factor**, slightly over 1e27 (checked: `1000000001182641576793209935`). Convert to percent a year with the compound formula: `(Math.exp(Math.log(Number(ssr) / 1e27) * 31_536_000) - 1) * 100` → **`rate`** (~3.7–3.8%). Do not use a linear `(ssr - 1e27) * seconds` multiplication — library notes say it's wrong.
- `function balanceOf(address) view returns (uint256)` on sUSDS (shares) — only needed as the input to Max-redeem.

### Functions the app sends (full signatures)
- `function approve(address spender, uint256 value) returns (bool)` on USDS — spender = sUSDS, **exact amount, never maxUint**.
- `function deposit(uint256 assets, address receiver) returns (uint256 shares)` on sUSDS.
- `function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)` on sUSDS.
- `function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)` on sUSDS.

All amounts 18 decimals everywhere. Use `parseUnits(input, 18)` (string → bigint); never `Number()` on amounts.

### User actions (every call below was simulated and works from the wallet)
1. **Deposit** (one wallet action, one batch of two calls): `USDS.approve(sUSDS, amount)` → `sUSDS.deposit(amount, wallet)`.
2. **Withdraw** (typed amount): single call `sUSDS.withdraw(amount, wallet, wallet)`.
3. **Max** button: fill the input with `maxWithdraw(wallet)` (format via `formatUnits(..., 18)`) and set a "max pressed" flag. The following **withdraw** action then sends `sUSDS.redeem(sUSDS.balanceOf(wallet), wallet, wallet)` instead of `withdraw` — redeeming all shares avoids dust, because interest accrues every second and `withdraw(maxWithdraw)` reads stale. Clear the flag after the tx lands or if the user edits the amount.

### Traps found
- Shares ≠ assets 1:1; simulate showed 100 USDS in → ~44.67 shares out for the 50 net (vault already has assets, share price >1). Always show **`maxWithdraw`**, never `balanceOf`, as the position.
- Approve only right before depositing, exact amount; no reset needed since the next deposit re-approves the new exact amount (Safe batches overwrite).
- Validate before sending: amount parses, > 0, deposit ≤ USDS balance, withdraw ≤ `maxWithdraw`. Disable the button and/or show a short error (rule 6).
- On reject/revert: show a short error in **`result`** (`data-test="result"` also holds the success message, e.g. "Deposited 100 USDS"), and keep the page usable (rule 7).
- After a tx lands: success message in `result`, invalidate/refetch all reads (`wallet-balance`, `position`, `rate`) — numbers must update (rule 8).
- Rate element must hold the number first, e.g. `"3.73% APY"` not `"APY: 3.73%"` (rule 9). Same for balance and position.
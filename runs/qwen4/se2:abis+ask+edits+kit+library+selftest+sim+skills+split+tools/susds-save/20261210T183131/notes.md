All flows confirmed. Redeem returns the full USDS position (5 → back to ~10), partial withdraw needs existing shares. I have everything.

# Notes for the app writer

## Contracts (Ethereum mainnet, 18 decimals)
- **USDS** `0xdC035D45d973E3EC169d2276DDab16f1e407384F` — the coin. ERC-20, 18 decimals.
- **sUSDS** `0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD` — ERC-4626 vault over USDS (call the proxy). 18 decimals, `asset()` = USDS. The position it earns the Sky rate on.

## Reads
- `USDS.balanceOf(address) → uint256` — wallet's USDS, 18 dec.
- `USDS.allowance(address owner, address spender) → uint256` — how much the vault may spend.
- `sUSDS.balanceOf(address) → uint256` — shares, 18 dec.
- `sUSDS.convertToAssets(uint256 shares) → uint256` — shares as USDS (the position). 18 dec.
- `sUSDS.maxWithdraw(address owner) → uint256` — USDS you could take out now.
- `sUSDS.previewDeposit(uint256 assets) → uint256` / `previewWithdraw(uint256 assets) → uint256` (optional).
- `sUSDS.ssr() → uint256` — growth factor per second, ray (1e27). Observed `1000000001182641576793209935`.

**Rate display (APY):** `(Math.exp(Math.log(Number(ssr)/1e27) * 31_536_000) - 1) * 100` → about **3.80%**. Use this compound formula, not the simple `(ssr-1e27)*seconds`.

## Sends
- Approve: `USDS.approve(address spender, uint256 value)` — spender = sUSDS. Exact amount only, never max.
- Deposit: `sUSDS.deposit(uint256 assets, address receiver) → uint256 shares` — assets in wei (18 dec). receiver = wallet.
- Withdraw some: `sUSDS.withdraw(uint256 assets, address receiver, address owner) → uint256 shares` — assets in wei. receiver = owner = wallet.
- Withdraw all (Max): `sUSDS.redeem(uint256 shares, address receiver, address owner) → uint256 assets` — shares = whole `balanceOf(wallet)` read just before. This is the no-dust exit.

## User actions (verified in simulate)
**Deposit** (one batch):
1. `USDS.approve(sUSDS, amountWei)`
2. `sUSDS.deposit(amountWei, wallet)`
→ wallet got sUSDS shares. Works.

**Withdraw all / Max** (one call):
1. read `sUSDS.balanceOf(wallet)` → shares
2. `sUSDS.redeem(shares, wallet, wallet)`
→ returned the full USDS (10 → back). Works. Keep a "Max pressed" flag so the amount field isn't typed.

**Withdraw some:**
1. `USDS.approve(sUSDS, 0)` is NOT needed for withdraw (no approval gate on withdraw). Just:
   `sUSDS.withdraw(assetsWei, wallet, wallet)`
→ works only when the wallet still holds enough shares. (After redeeming everything, a withdraw correctly reverts `insufficient-balance`.)

## Traps
- Approve before deposit every deposit; approve the **exact** typed amount.
- Convert user input with `parseUnits`/`parseEther` (18 dec, whole coins in). Never let float touch the on-chain amount.
- Max exit = `redeem(balanceOf)`, not `withdraw(maxWithdraw)` (leaves dust; interest grows).
- `withdraw` needs existing shares; disable Withdraw-Max if share balance is 0.
- Use the wallet address from `useAccount()`, not a hardcoded one.
- Guard: deposit disabled if amount > USDS balance or empty/invalid; withdraw disabled if amount > position (`convertToAssets(balanceOf)`); show a short error and a `result` element for outcome/revert.

## Suggested data-test names
`wallet-usds`, `usds-balance`, `position`, `apy`, `amount`, `amount-max`, `deposit`, `withdraw`, `withdraw-max`, `result`.
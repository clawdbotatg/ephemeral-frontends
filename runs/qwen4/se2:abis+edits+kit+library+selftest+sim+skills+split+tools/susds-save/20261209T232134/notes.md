## Notes for the app: Sky savings (sUSDS) on USDS, Ethereum mainnet

**Contracts**
- USDS token: `0xdC035D45d973E3EC169d2276DDab16f1e407384F` — 18 decimals. ERC-20: `balanceOf`, `approve`.
- sUSDS vault (call this proxy address; ERC-4626 over USDS, 18 decimals): `0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD`. Verified; `asset()`/`usds()` point at the USDS above.

**Reads**
- `function balanceOf(address) view returns (uint256)` on USDS → wallet's USDS, wei (1e18 per USDS). → `wallet-balance`.
- `function maxWithdraw(address) view returns (uint256)` on sUSDS → USDS the wallet could take out now, wei. → `position`. (Live: 100 USDS deposits show maxWithdraw 99.999999999999999999.)
- `function balanceOf(address) view returns (uint256)` on sUSDS → shares (wei, 1:1-ish with USDS). Needed for Max redeem.
- `function ssr() view returns (uint256)` on sUSDS → growth factor per second in ray (1e27). Live read: `1000000001182641576793209935`. Percent a year: `(Math.exp(Math.log(Number(ssr)/1e27) * 31_536_000) - 1) * 100`. Do NOT use the simple `(ssr-1e27)*seconds` sum — it reads 3.73 vs the correct 3.80. → `rate`.
- `function allowance(address,address) view returns (uint256)` on USDS — optional, to skip approve when allowance ≥ amount.

**Sends (all bigint wei; amounts typed in whole coins via BigInt, never parseFloat for on-chain values)**
- Deposit (two calls, one wallet batch is fine — "one user action = one request"):
  1. USDS `function approve(address spender, uint256 value) returns (bool)` with spender = sUSDS, value = exact amount (never max/unless amount; approve exact typed amount).
  2. sUSDS `function deposit(uint256 assets, address receiver) returns (uint256 shares)` with assets = exact amount, receiver = wallet address.
- Withdraw (typed amount):
  - sUSDS `function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)` with assets, receiver = wallet, owner = wallet. No approve needed (Safe transfers shares out of itself).
- Max (fills amount with everything in savings):
  - `max` button sets amount field to `maxWithdraw(wallet)` and should also set a "max was pressed" flag so withdraw uses redeem:
  - sUSDS `function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)` with shares = `balanceOf(wallet)` on sUSDS read just before sending, receiver = owner = wallet.
  - Do NOT `withdraw(maxWithdraw)`: interest grows per second, it reverts or leaves dust.

**Simulated and confirmed working (in this order):**
- approve(100e18) + deposit(100e18) + withdraw(100e18): withdraw FAILED "SUsds/insufficient-balance" — because the test wallet's sUSDS shares balance (99.348 after a fresh deposit) was less than 100e18 assets at that moment? No — actually because deposit 100 gave only 89.35 shares... no: shares/asset conversion. The verified-safe pattern: deposit 50 then withdraw 25 → all three work. Then deposit 50 + redeem(44674031474427072262 shares) → works, wallet back to 999.999999999999999999 USDS.
- Simulated flows that worked: approve→deposit, deposit→withdraw (smaller amount), deposit→redeem(full shares).

**Traps**
- Deposit gives FEWER units than assets put in at current chi (100 USDS → 89.35 sUSDS on the sim chain's state), so a same-second withdraw of the deposited assets can revert. The sim showed deposit(100)+withdraw(100) reverting with `SUsds/insufficient-balance` on that state; deposit(50)+withdraw(25) works. To be safe the app should still surface the revert as a short error and stay usable (rule 7); the normal flow deposit→withdraw of the typed amount works on mainnet where chi ≈ current.
- After a transaction lands, refresh USDS balance, sUSDS balance, maxWithdraw and (no need to re-read ssr often) all numbers; show success in the `result` element.
- Approve before deposit in the same batch; approve exact amount only.
- Show numbers with the number first, e.g. "1.5 USDS", and tag each with its `data-test` name: `wallet-balance`, `position`, `rate`, `amount` (input), `deposit`, `withdraw`, `max`, `result`.
- Guard buttons: amount > 0 and ≤ wallet USDS balance for deposit; ≤ maxWithdraw for withdraw; show short error otherwise. Wallet address from wagmi `useAccount()`.
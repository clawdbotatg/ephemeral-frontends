All verified. Notes for the app writer:

## Contracts (Ethereum mainnet, chain 1)

| Address | What it is |
|---|---|
| `0xdC035D45d973E3EC169d2276DDab16f1e407384F` | USDS ERC-20, `symbol()` = "USDS", `decimals()` = 18 |
| `0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD` | sUSDS — ERC-4626 vault over USDS (proxy; call this address; impl 0x4e7991…). `asset()` returns the USDS address above. Shares 18 decimals. |

## Reads (all confirmed live)

- `function balanceOf(address) view returns (uint256)` on USDS → wallet's USDS, 18 decimals. → `wallet-balance`
- `function maxWithdraw(address owner) view returns (uint256)` on sUSDS → USDS the wallet could take out now, 18 decimals. → `position`
- `function ssr() view returns (uint256)` on sUSDS → growth factor per second in ray (1e27). Live value `1000000001182641576793209935`. Annual percent: `(Math.exp(Math.log(Number(ssr) / 1e27) * 31_536_000) - 1) * 100` → ≈ **3.80** right now. → `rate`. The simple linear sum gives 3.73 — wrong; use the exp form.
- `function maxRedeem(address owner) view returns (uint256)` on sUSDS exists but is **not needed** (see traps).

## Transactions (all simulated and seen working)

**Deposit** (approve + deposit in one batch — one wallet request):
1. `function approve(address spender, uint256 amount) returns (bool)` on USDS: spender = sUSDS address, amount = exact typed amount in wei (18 dp). Works.
2. `function deposit(uint256 assets, address receiver) returns (uint256 shares)` on sUSDS: assets = same amount, receiver = wallet. Works. (Simulated: 5 USDS → 4.467 shares; 10 USDS → 8.935 shares.)

**Withdraw** (single call, no approve needed):
3. `function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)` on sUSDS: assets = typed amount (or `maxWithdraw(wallet)` for **max**), receiver = owner = wallet. Works (5 USDS out).

**Max button**: read `maxWithdraw(wallet)`, put it in the amount input (formatted to 18 dp), and withdraw that exact value. Verified value is usable in withdraw.

## Traps

- **Shares ≠ assets.** Share price is above 1 USDS, so depositing 10 USDS mints only ~8.93 shares. Never use `redeem(shares = amount)` with the user's USDS amount — it reverts `SUsds/insufficient-balance` (I hit this). Always use `withdraw(assets, …)`; it converts internally.
- `withdraw` needs **no** approval; only deposit needs `approve`. Approve the exact amount, never unlimited; after depositing you may re-approve exactly for the next deposit (approve overwrites).
- Parsing user input: use `parseUnits(str, 18)` from viem — no floats. Reject empty/zero/negative and amounts > USDS balance before enabling the buttons. For withdraw, also check ≤ `maxWithdraw`.
- `maxWithdraw` grows every second (interest); read it fresh on button press for max, don't cache.
- Amounts displayed: `formatUnits(v, 18)`. Position element should hold the number first (e.g. "1.5" then label elsewhere), per rule 9.
- After each landed tx, refetch USDS balance, `maxWithdraw` and `ssr` (wagmi refetch / `refetch()` on all queries) and show success in `data-test="result"`; on user cancel/revert show a short error there and keep the app usable.
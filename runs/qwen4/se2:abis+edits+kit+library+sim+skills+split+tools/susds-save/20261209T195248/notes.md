# Notes for the app writer: Sky Savings on USDS (Ethereum mainnet, chain 1)

## Contracts

- **USDS** `0xdC035D45d973E3EC169d2276DDab16f1e407384F` — ERC-20, **18 decimals**, symbol "USDS" (read live).
- **sUSDS** `0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD` — ERC-4626 vault over USDS, 18 decimals, shares = sUSDS. It is a proxy; always call this address. Its `asset()` returns the USDS address above (verified).

## Reads

- `function balanceOf(address) view returns (uint256)` on USDS, arg = wallet → `wallet-balance`, wei, 18 dec.
- `function maxWithdraw(address owner) view returns (uint256)` on sUSDS → `position` (USDS the wallet could take out, wei).
- `function balanceOf(address) view returns (uint256)` on sUSDS → shares (only needed for Max redeem).
- `function ssr() view returns (uint256)` on sUSDS → Sky Savings Rate, a growth factor per second in ray (1e27). Live value: `1000000001182641576793209935` (≈3.73% simple). Convert to APY with compounding:
  `(Math.exp(Math.log(Number(ssr) / 1e27) * 31_536_000) - 1) * 100` → about **3.80%** today. Show with `data-test="rate"`, e.g. "3.80%". Do **not** use the simple linear formula (library says it is wrong).

## Sends (verified in simulate)

**Deposit "A" USDS** — one wallet request = one batch of two calls:
1. USDS `function approve(address spender, uint256 value) returns (bool)` with `(sUSDS, A_wei)` — exact amount only, never unlimited.
2. sUSDS `function deposit(uint256 assets, address receiver) returns (uint256 shares)` with `(A_wei, wallet)`.
Simulated: 1 USDS in → +0.893493867 sUSDS shares, −1 USDS. ✔

**Withdraw "A" USDS** — single call:
- sUSDS `function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)` with `(A_wei, wallet, wallet)`.
Simulated: 0.5 USDS out. ✔

**Max button** (`max` test name): fill the amount input with `maxWithdraw(wallet)` (convert wei → 18-dec string). Simpler alternative also verified: after deposit, read `balanceOf(wallet)` shares and redeem them all:
- sUSDS `function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)` with `(shares, wallet, wallet)`. Simulated: returned wallet to 9.999999999999999999 USDS (1 wei dust from growth — acceptable). If you want zero dust, `redeem` with fresh shares is better than `withdraw(maxWithdraw)`.

## UI behaviour

- Amount input `data-test="amount"`: whole-coins string like "1.5". Parse with bigint math only (`BigInt(intPart) * 10n**18n + BigInt(frac padded to 18)`); never `parseFloat` into a wei number.
- Deposit disabled unless: input is a positive number with ≤18 decimals, and USDS `balanceOf(wallet) ≥ amount`.
- Withdraw disabled unless: valid positive amount, ≤ `maxWithdraw(wallet)` (use `previewWithdraw` or compare against maxWithdraw with a small safety margin).
- `wallet-balance` element shows the USDS number first ("10 USDS"). Same for `position` and `rate`.
- After a tx lands: show success in `data-test="result"`, and refetch all reads (wagmi query invalidation / `refetch`).
- On user reject or revert: short error into `result`, page stays usable.
- Batch = one `useSendUserOperation`/Safe batch or the scaffold-eth batch helper; the library confirms approve+deposit is normally sent as one batch.

## Traps

- Never call `withdraw(maxWithdraw)` for Max — interest grows every second, so that amount reverts or leaves dust. Use `redeem(shares, …)` for "everything".
- Shares ≠ assets: 1 USDS ≈ 0.8935 shares right now (exchange rate ~1.119). Show the position in **USDS** via `maxWithdraw`, not raw shares.
- sUSDS has a `deposit(uint256,address,uint16)` overload; the 2-arg version exists — use `(assets, receiver)`.
- The rate compounds per second; recomputing per render from the same `ssr` read is fine (ssr changes rarely, via `drip()`).
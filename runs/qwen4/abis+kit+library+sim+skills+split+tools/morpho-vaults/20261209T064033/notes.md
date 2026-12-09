The library forbids finding or hard-coding vault addresses — the app must fetch the vault list from Morpho's API at runtime (the one allowed external call), then verify each vault on chain. I can't simulate vault transactions because I have no real vault address to use. Everything else (USDC, ERC-4626/4626 call shapes, approve flow) is checked.

# Notes for the app writer

## Chain / wallet
- Base (chain id 8453). Wallet = Safe; address and chain come from Safe Apps SDK. Read chain via wallet-provided client only.

## Contract addresses (verified with tools)
- **USDC (Base): `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`** — "USDC", `decimals()` = **6**, `totalSupply()` ≈ 4.08e15 (6dp). Proxy `FiatTokenV2_2`. Standard ERC-20 ABI confirmed.
- **Vault addresses: NOT known ahead of time.** No contract lists them; do not hard-code any. The app fetches them at runtime from `https://api.morpho.org/graphql` (the only allowed outside-chain call):

```ts
const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
// variables: { c: [8453], a: [USDC], n: 6 }
```
  - Sort: biggest by `state.totalAssetsUsd` (desc, already done server-side). `netApy` is a fraction: 0.0421 → "4.21%". `netApy` and `curators` can be null — handle (show "—").
  - **Verify each returned address on chain: read `asset()` and keep only if it equals the USDC address.** Drop failed checks silently.

## Vault functions (ERC-4626, from library notes)
- `function asset() view returns (address)`
- `function decimals() view returns (uint8)` — share decimals, may differ from 6.
- `function balanceOf(address) view returns (uint256)` — shares (6dp on Morpho vaults).
- `function convertToAssets(uint256 shares) view returns (uint256)` — USDC (6dp). This is the position.
- `function deposit(uint256 assets, address receiver) returns (uint256 shares)` — assets in USDC 6dp.
- `function withdraw(uint256 assets, address receiver, address owner)` — assets in USDC 6dp.
- `function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)` — whole-share exit.
- USDC: `approve(address spender, uint256 value) returns (bool)`, `allowance(address,address)`, `balanceOf(address)` — all 6dp.

## User actions

**Deposit (one batch, one signature):**
1. `USDC.approve(vault, amount)` — exact typed amount in 6dp units, never unlimited.
2. `vault.deposit(amount, wallet)`.

Verified in simulate: `approve` from the test wallet succeeds and sets allowance exactly (e.g. 1,500,000 = 1.5 USDC). The `deposit` call itself could not be simulated (no vault address exists to test against — it only arrives from the API at runtime), but it is the standard ERC-4626 shape from the library.

**Withdraw a typed amount:** `vault.withdraw(assets6dp, wallet, wallet)` — single call, no approve needed.

**Withdraw all (Max + Withdraw):** read `vault.balanceOf(wallet)` (shares) immediately before sending, then `vault.redeem(shares, wallet, wallet)`. **Traps:** `withdraw` with a typed number leaves dust shares behind — the "everything" path must use `redeem` with the full share balance. If shares are 0, don't send (disable the button).

## Pre-flight checks (before asking the wallet)
- Amount parses to a whole-coins string; convert "1.5" → 1500000 with string math (BigInt on `whole*10**6 + frac`), never `parseFloat` onto chain values.
- Deposit enabled only if amount > 0 and `USDC.balanceOf(wallet) >= amount`.
- Withdraw typed: amount > 0 and ≤ position (`convertToAssets(shares)`).
- No vault picked / list still loading: buttons off with a short hint.

## After a transaction
Show success in `data-test="result"` (e.g. "Deposited 1.5 USDC"), then refetch wallet balance, position, share balance — all page numbers.

## UI/test names
- `wallet-balance` — element text starts with the number, e.g. "12.5 USDC".
- `vault` — one element per row, `data-address="0x…"`, text contains name and rate like "4.21%".
- `position`, `amount` (input), `deposit`, `withdraw`, `max` (button), `result`.

## Traps
- Morpho share `decimals()` may differ from asset decimals — do conversions via `convertToAssets`, never assume 1:1 shares.
- `netApy` nullable; rate display must not crash.
- Approve exact amount; a stale larger allowance is fine (deposit pulls only `assets`).
- USDC approve returns bool and doesn't revert on non-zero→non-zero change, so re-approving smaller amounts in a batch is safe.
- User cancel → short error, keep UI usable; never clear the picked vault.
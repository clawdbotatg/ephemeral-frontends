Research done. The library says vault addresses must come from Morpho's API at runtime (no on-chain registry, and my memory of addresses is forbidden — two guesses I tried had no contract). Here are the notes.

# Notes: Morpho USDC vault app (Base)

## Contracts

| Address | What |
|---|---|
| `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | USDC on Base. Verified: `symbol()` = "USDC", `decimals()` = 6. All amounts below are in 6-decimal units. |
| vault addresses | **Not hardcoded.** Fetched from Morpho's GraphQL API at runtime (see below). The library explicitly says there is no contract that lists vaults; do not write addresses from memory. |

## Vault list (the one allowed outside call)

POST to `https://api.morpho.org/graphql`:

```ts
const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
body: { query, variables: { c: [8453], a: [USDC], n: 6 } }
```

- `items[i].address`, `items[i].name`, `items[i].state.netApy`.
- **netApy is a fraction**: 0.0421 → show as "4.21%". `netApy` can be null (hide the rate or show "—"). Format with `(netApy * 100).toFixed(2)`.
- Before listing a vault, read `asset()` on it and keep it only if it equals the USDC address.

## ERC-4626 vault functions (all verified in library)

Reads (wagmi):
- `function balanceOf(address account) view returns (uint256)` — **shares**, not USDC.
- `function convertToAssets(uint256 shares) view returns (uint256 assets)` — shares → USDC (6 dec). This is `position`.
- `function asset() view returns (address)` — validation.
- USDC: `function balanceOf(address account) view returns (uint256)` (6 dec) — `wallet-balance`; `function allowance(address owner, address spender) view returns (uint256)`.

Writes (via wallet):
- `function approve(address spender, uint256 value) returns (bool)` on USDC, spender = vault, value = exact typed amount in 6-dec units.
- `function deposit(uint256 assets, address receiver)` on vault — assets in USDC 6-dec.
- `function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)` — partial withdraw, typed amount.
- `function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)` — full exit. **Max + Withdraw must use `redeem` with the whole `balanceOf` shares read just before sending; `withdraw` with a typed number leaves dust shares behind.**

## User actions

**Deposit(amount X)** — 2 wallet requests, or 1 batch if Safe batching is used:
1. USDC `approve(vault, X_6dec)` — exact amount, never maxUint256.
2. Vault `deposit(X_6dec, WALLET)`.

**Withdraw(amount X < position)**:
1. Vault `withdraw(X_6dec, WALLET, WALLET)`.

**Max then Withdraw (exit all)**:
1. Read `balanceOf(WALLET)` on vault (shares).
2. Vault `redeem(shares, WALLET, WALLET)`.

## UI requirements

- `wallet-balance`: USDC balance, e.g. "12.50 USDC" (divide by 1e6 without floats for on-chain math; display formatting is fine).
- `vault`: one element per row with `data-address="0x…"`, text includes name and rate "4.21%".
- `position`: `convertToAssets(balanceOf(WALLET))`, 6-dec, for the picked vault only.
- `amount` input, `deposit` + `withdraw` buttons on the page together, `max` button fills the box with the **position in USDC** (convertToAssets of shares), not the wallet balance.
- `result`: message after a tx lands; refresh balances (refetch USDC balance, shares).

## Traps

- Share ≠ asset: shares have their own decimals (often 18) — never compare or send `balanceOf` as a USDC amount; always go through `convertToAssets`.
- Approve exactly the typed amount; skip re-approving if allowance ≥ amount.
- Max for withdraw = all shares via `redeem`, not a typed number.
- Parse the amount string as integer math (split on ".", parseInt) — no floats into `parseUnits`-style conversions.
- Disable Deposit if amount empty/0, > wallet balance, or no vault picked; disable Withdraw if amount > position (or use redeem path for full exit).
- netApy null → no rate text; user cancel/reject → short error, keep app usable.

Note: I could not simulate any deposit/withdraw because no vault address is available to the tools (API-only, and the two candidate addresses I tried have no contract on this network's view). The app fetches addresses from the API at runtime; the ERC-4626/USDC calls above are the ones the library documents.
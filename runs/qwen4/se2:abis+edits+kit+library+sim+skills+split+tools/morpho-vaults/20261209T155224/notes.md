I have what I need from the library; the vault list comes from the Morpho API at runtime, so there are no hard-coded vault addresses to verify. Writing up the notes.

```
# Notes for the app: Morpho USDC vaults on Base

## Addresses (checked in library)
- Base USDC: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` — ERC-20, **6 decimals**. Symbol USDC.
- Vault addresses: **never hard-code**. Fetch from Morpho's API at runtime (one allowed outside call), then verify each vault by reading `asset()` and keeping only those whose asset is the USDC address above.

## Vault list (Morpho GraphQL API)
POST https://api.morpho.org/graphql, body:
```ts
const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
// variables: { c: [8453], a: [USDC], n: 6 }
```
- `items[].address` = vault (ERC-4626), `items[].name` = vault name.
- `state.netApy` is a **fraction**: 0.0421 means 4.21%. It can be `null` (show "–"). Format as `(netApy*100).toFixed(2) + "%"`.
- `state.totalAssetsUsd` can also be null.

## Reads (wagmi, per vault row and for the selected vault)
- USDC wallet balance: `function balanceOf(address) view returns (uint256)` on USDC — 6 decimals; display /1e6. → `wallet-balance`.
- Verify asset: `function asset() view returns (address)` on the vault — must equal USDC.
- Shares: `function balanceOf(address) view returns (uint256)` on the vault — shares, vault's own decimals.
- Position: `function convertToAssets(uint256 shares) view returns (uint256)` on the vault — returns **USDC (6 decimals)**. → `position`.
- Max: position = `convertToAssets(balanceOf(wallet))`.

## Transactions
Deposit (two wallet requests in one action is fine as approve+deposit; one user action = one flow):
1. `function approve(address spender, uint256 amount) returns (bool)` on USDC — spender = selected vault, amount = exact typed amount in 6-dec units (parse "1.5" with BigInt math: `BigInt("1.5") * 10n**6n` style, never floats; better: split on "." manually).
2. `function deposit(uint256 assets, address receiver) returns (uint256 shares)` on the vault — assets exact amount, receiver = WALLET.

Withdraw typed amount:
- `function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares, uint256 assetsOut)` on the vault — assets = typed amount (6 dec), receiver = WALLET, owner = WALLET. No approve needed.

Max withdraw (must leave nothing behind):
- Read vault `balanceOf(WALLET)` (shares) immediately before sending, then
- `function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets, uint256 sharesOut)` with the whole share balance.
- The Max button fills the amount box with the **position** (assets value from `convertToAssets(balanceOf)`), not the wallet USDC balance; when the box holds that max, Withdraw should send `redeem`.
  Simpler rule: if typed amount >= position in 6-dec units (or a `isMax` flag set by Max), use `redeem`; otherwise `withdraw`.

## Simulate status
Vault addresses only exist at runtime (from the API), so no pre-simulated calls were possible; the flows above are the documented Morpho/ERC-4626 flows from the checked library notes. USDC approve/deposit are standard ERC-20/4626.

## UI / test names
- `wallet-balance` — USDC balance number, value first ("12.345678 USDC").
- `vault` — one row per vault, `data-address` = vault address; row text includes rate like "4.21%".
- `position` — USDC in picked vault.
- `amount` — input box; `deposit`, `withdraw` buttons always both visible; `max` button; `result` — success/error message after a tx.

## Traps
- netApy is a fraction and nullable; totalAssetsUsd nullable.
- API addresses must be verified via `asset()` before listing (library instruction).
- USDC has 6 decimals — never use plain `parseFloat`; parse decimal strings with BigInt.
- `withdraw` of the typed number leaves dust shares; only `redeem` of all shares leaves nothing.
- Approve exactly the typed amount, never unlimited.
- Guard: disable Deposit when amount empty/0 or > wallet balance; disable Withdraw when amount > position; show short errors on revert/cancel and re-read balances after landing (refetch queries).
```
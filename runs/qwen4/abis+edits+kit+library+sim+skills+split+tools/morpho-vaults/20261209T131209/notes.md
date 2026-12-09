I can't get vault addresses from my tools (the library forbids guessing them; only the Morpho API, which the app calls at runtime, knows them), so I verified everything else. Notes for the writer:

```
## Notes: USDC vault app on Base

### Addresses (checked with tools / library)
- USDC (Base, chain 8453): 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 — decimals() = 6 (read live). Symbol "USDC".
- Vault addresses: NOT hardcoded. Fetch at runtime from Morpho GraphQL API (this external fetch is allowed):

  POST https://api.morpho.org/graphql
  query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}
  variables: { c: [8453], a: [USDC], n: 6 }

  - netApy is a fraction (0.0421 = 4.21%); format as `(apy*100).toFixed(2) + "%"` → "4.21%". netApy can be null → show "—".
  - After fetching, verify each item: read `asset()` on the vault and keep it only if it equals the USDC address.

### Vault contract interface (ERC-4626, from library — no live vault address was available to re-verify)
Reads:
- function asset() view returns (address)              → the coin (USDC); verify per vault.
- function balanceOf(address owner) view returns (uint256 shares)   → shares, vault's own decimals (usually 6, but never assume).
- function convertToAssets(uint256 shares) view returns (uint256 assets) → USDC, 6 decimals. THIS is the position.
- function totalAssets() view returns (uint256)        → optional, for Max context.
Sends (receiver/owner = wallet address):
- USDC: function approve(address spender, uint256 value) returns (bool)  — exact typed amount (in 6-dec units), spender = vault.
- function deposit(uint256 assets, address receiver) returns (uint256 shares)
- function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)
- function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)

### Wallet USDC
- USDC: function balanceOf(address) view returns (uint256) — 6 decimals. Display whole/trimmed value ("1.5"), never Float→chain.

### User actions
Deposit (typed amount A, human units):
1. Batch (one wallet signature): [USDC.approve(vault, A_units), vault.deposit(A_units, WALLET)]
   A_units = parse human string in 6-decimals via BigInt math (e.g. integer part * 10^6 + padded fraction); reject > wallet USDC balance before sending.

Withdraw typed amount A:
1. Single call: vault.withdraw(A_units, WALLET, WALLET)   (no approve needed)
   Reject if A_units > position (convertToAssets(balanceOf(WALLET))) or > totalAssets.

Max button: fills the box with the wallet's POSITION: convertToAssets(balanceOf(WALLET)) / 10^6, not the wallet's USDC balance.
Withdraw Max must leave nothing behind: if box equals the full position (or user pressed a "Max = all" path), send redeem(balanceOf(WALLET), WALLET, WALLET) reading the share balance right before signing, instead of withdraw. If they typed the position amount manually and it equals the whole position, redeem is safest (withdraw can round-share and leave dust).

### Validation / UX
- No vault picked → hide position box; `vault` rows: each has data-test="vault" AND data-address="0x…", text includes name and "4.21%".
- `wallet-balance` element text starts with the number ("1.5 USDC", not "Balance: 1.5").
- `position`, `amount` (input), `deposit`, `withdraw`, `max`, `result` data-tests as named.
- Disable Deposit/Withdraw when: no vault, amount empty/≤0/invalid, amount > balance (deposit) or > position (withdraw). Show short error text otherwise.
- Wallet errors/cancel → short message in `result`, UI stays usable; refetch balances after success.

### Traps
- Share decimals of a vault may differ from 6 — always use convertToAssets/previewDeposit, never raw shares as USDC.
- Morpho Blue (0xBBBB…FFCb) is NOT a vault; the API query with assetAddress filter keeps results to real ERC-4626 vaults.
- netApy may be null; curators may be null.
- I could not simulate against a real vault address (none obtainable with my tools); the ERC-4626 calls above are the library's verified signatures. The only un-simulated pieces are deposit/withdraw/redeem on a vault whose address comes from the API at runtime.
```
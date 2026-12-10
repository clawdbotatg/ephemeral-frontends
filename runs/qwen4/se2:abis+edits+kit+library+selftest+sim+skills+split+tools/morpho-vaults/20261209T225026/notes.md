## Notes for the app writer (Morpho USDC vaults on Base)

**Addresses (all verified by reading them)**
- USDC on Base: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, **6 decimals**. Wallet balance: `balanceOf(address) → uint256` (6 decimals).
- Vault list: there is **no on-chain registry**. Fetch Morpho's API at runtime (the only allowed external call), per library notes:
  ```ts
  const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
  fetch("https://api.morpho.org/graphql", {method:"POST", headers:{"content-type":"application/json"},
    body: JSON.stringify({query, variables:{c:[8453], a:[USDC], n:6}})})
  ```
  `netApy` is a fraction (0.0421 = 4.21%); may be null → show "—". **Verify each item: read `asset()` on the vault and keep it only if it equals the USDC address above.** Do not render a vault before this check passes.
- Example verified vault: **Gauntlet USDC Prime** `0xee8f4ec5672f09119b96ab6fb59c27e1b7e44b61` (name "Gauntlet USDC Prime", asset = USDC ✓). ERC-4626, **share decimals 18**, ~1.1236 USDC per share.

**Vault functions (verified by simulate; receiver/owner = wallet address)**
- `function name() view returns (string)`
- `function decimals() view returns (uint8)` → 18
- `function balanceOf(address) view returns (uint256)` → shares (18 dec)
- `function convertToAssets(uint256 shares) view returns (uint256 assets)` → USDC units (6 dec). Position = `convertToAssets(balanceOf(wallet))`.
- `function convertToShares(uint256 assets) view returns (uint256)` (for Max, optional; simpler: Max = position in USDC)
- `function maxRedeem(address owner) view returns (uint256 shares)` (optional)
- `function deposit(uint256 assets, address receiver) returns (uint256 shares)` — assets in 6-dec USDC
- `function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)` — assets, 6 dec
- `function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)` — shares, 18 dec

**User flows (all simulated successfully)**
- Deposit (two wallet requests): 1) USDC `approve(vault, amount)` with the exact parsed amount (6 dec, e.g. "1" → "1000000"), then 2) `deposit(amount, wallet)`. Simulated: approve works, deposit works, wallet gets vault shares.
- Withdraw typed amount: single tx `withdraw(amount, wallet, wallet)`. Simulated: works, +0.5 USDC back.
- Max / withdraw-all: Max button fills the box with the **position** (`convertToAssets(balanceOf(wallet))`, 6 dec, formatted). Withdraw of the whole thing must use `redeem(balanceOf(wallet), wallet, wallet)` — read the share balance right before sending. Simulated: after redeem, share balance = 0 exactly, USDC back. A typed `withdraw` of the full asset amount can leave dust shares; so: if the typed amount equals the full position (or user hit Max), send `redeem` with the full shares instead of `withdraw`.
- Approvals are exact amounts, never unlimited. Re-approve exact amount each deposit (simulate showed approve→deposit works; overwriting allowance with the exact new amount is fine).

**Checks before sending**
- Parse the typed string with `parseUnits(str, 6)` — never floats; reject non-numeric, ≤ 0, or more decimals than 6.
- Disable Deposit if amount > wallet USDC balance; disable Withdraw if amount > position; both also disabled when picked vault missing or amount empty/invalid.
- Guard `balanceOf`/`convertToAssets` reads while data is loading.

**UI**
- Rows: `data-test="vault"` plus `data-address="0x…"`, text contains name and rate like "4.21%".
- `wallet-balance`, `position`, `amount` (input), `deposit`, `withdraw`, `max` (button), `result` (status text after tx; also show errors on refusal/cancel and refresh balances after success).
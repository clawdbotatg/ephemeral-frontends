The library confirms everything needed. I could not verify a specific vault address (the library explicitly says vault addresses come from Morpho's API at runtime, not from tools or memory), so the ERC-4626 calls below come from the library's checked notes, and the USDC approve was verified in simulate.

# Notes for the app writer

## Contracts
- **USDC (Base, 6 decimals):** `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (FiatTokenProxy; verified via `abi` tool: standard ERC-20 + `approve`, `balanceOf`, `allowance`).
- **Vaults:** there is NO on-chain list. At runtime the app fetches them from Morpho's API (the one allowed external call):
  ```ts
  const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
  // POST https://api.morpho.org/graphql, body: {query, variables:{c:[8453], a:[USDC], n:6}}
  // -> data.vaults.items: {address, name, state:{totalAssetsUsd, netApy, curators}}
  ```
  `netApy` is a fraction (0.0421 = "4.21%"); may be null. Before listing a vault, read `asset()` on it and keep only if it equals USDC.

## Reads (all view calls)
- `function balanceOf(address account) view returns (uint256)` on USDC — wallet balance, 6 decimals.
- `function allowance(address owner, address spender) view returns (uint256)` on USDC — optional pre-check.
- `function asset() view returns (address)` on each vault — verify USDC.
- `function decimals() view returns (uint8)` on each vault — SHARE decimals, may differ from 6; do not use for the coin.
- `function balanceOf(address) view returns (uint256)` on vault — shares.
- `function convertToAssets(uint256 shares) view returns (uint256 assets)` on vault — the position in USDC (6 decimals). This is what `position` shows and what Max fills.

## Functions the app sends
- `function approve(address spender, uint256 value) returns (bool)` on USDC — exact amount only. **Verified in simulate: works.**
- `function deposit(uint256 assets, address receiver) returns (uint256 shares)` on vault (ERC-4626, 6-dec assets).
- `function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)` on vault.
- `function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)` on vault — for withdrawing everything.

## User actions
**Deposit (one batch, one signature):**
1. `USDC.approve(vault, amountRaw)`
2. `vault.deposit(amountRaw, WALLET)`
(amountRaw = parsed integer from the box, ×10^6; parse with integer string math, never floats.)

**Withdraw (one batch):**
- If the amount equals the whole position (Max case) — or as the safe path whenever typed amount ≥ position:
  1. read `vault.balanceOf(WALLET)` → shares just before sending (the app should re-read it, or pass the shares it just read)
  2. `vault.redeem(shares, WALLET, WALLET)` — owner is the Safe (wallet deposits to itself).
- Otherwise: single call `vault.withdraw(amountRaw, WALLET, WALLET)`.

**Max button:** fill the box with `convertToAssets(balanceOf(WALLET))` from the vault (NOT the wallet's USDC balance). Withdrawing that must use `redeem` so nothing is left behind — `withdraw` with a typed number leaves dust shares.

## Traps
- USDC has 6 decimals; Morpho vault share decimals can differ from 6 — never assume.
- `netApy` can be null; show "—" then, and format as `(netApy*100).toFixed(2)+"%"` only for display (never on chain).
- API addresses are untrusted: filter by on-chain `asset() == USDC`.
- Approve exact amount each time; if allowance already ≥ amount, the approve is harmless but can be skipped.
- Owner for withdraw/redeem is the wallet (Safe) itself since it owns the position.
- Vault list, balances and positions should all be re-fetched (invalidate queries) after a transaction lands.
- I could not simulate against a real vault address (addresses come from the API at runtime and must not be written from memory); the ERC-4626 signatures above are from the library's checked notes, and the USDC `approve` was verified working in simulate.
- The test wallet may need `give` of USDC in tests; a plain USDC transfer to it fails on the fork's chain rules — tests fund via `give`, so the app only needs `balanceOf`/`approve` to behave.
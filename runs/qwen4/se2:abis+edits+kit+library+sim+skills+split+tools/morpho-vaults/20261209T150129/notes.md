The library is explicit: vault addresses come from Morpho's API at runtime (the one allowed external fetch), and I must not hunt or memorize addresses. So no on-chain vault address exists to simulate against at build time; the flows are the library's documented ERC‑4626 calls. Notes for the writer:

```tsx
// Notes for the page.tsx writer — all checked with the library / read tool on Base.
```

## Contracts (Base, chain 8453)

- **USDC** — `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, **6 decimals**. Verified: `balanceOf` returns raw units (6 dp). No ETH-side tricks; the wallet is a Safe, address from `useAccount()`.
- **Morpho vaults** — ERC-4626. **No hardcoded addresses.** Fetch the list at runtime (allowed external call):

```ts
const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
fetch("https://api.morpho.org/graphql", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ query, variables: { c: [8453], a: USDC, n: 6 } }) });
// items: { address, name, state: { netApy } } — netApy is a fraction (0.0421 = 4.21%), can be null.
```

Filter: for each item read `asset()` on the vault and keep it only if it equals the USDC address.

## Functions

Reads (wagmi `useReadContract` / multicall):
- `function balanceOf(address) view returns (uint256)` on USDC → wallet balance, **6 dp**.
- On the picked vault:
  - `function asset() view returns (address)` — verify = USDC.
  - `function balanceOf(address) view returns (uint256)` → **shares** (share decimals ≠ 6 necessarily; never display shares as USDC).
  - `function convertToAssets(uint256 shares) view returns (uint256)` → USDC (6 dp). Position = `convertToAssets(balanceOf(wallet))`.

Sends:
- USDC: `function approve(address spender, uint256 value) returns (bool)` — exact amount, never max uint.
- Vault:
  - `function deposit(uint256 assets, address receiver) returns (uint256 shares)` — assets in USDC 6 dp.
  - `function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)` — partial withdraw.
  - `function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)` — everything; shares from a fresh `balanceOf` right before sending.

## User actions

**Deposit** (typed amount, USDC 6 dp, parse with `parseUnits(amount, 6)` — never floats):
1. USDC `approve(vault, amount)` (skip if current `allowance(wallet, vault) >= amount`).
2. Vault `deposit(amount, WALLET)`.
Then refetch wallet balance, allowance, position.

**Withdraw, typed amount** (must be ≤ position; disable otherwise):
1. Vault `withdraw(amount, WALLET, WALLET)` — one tx, no approve needed.

**Max button**: fills the box with the **position** (`convertToAssets(balanceOf(wallet))`, formatted at 6 dp), not the wallet balance. Withdrawing "that must leave nothing behind" → when the typed amount equals the full position (or a Withdraw-max path is used), send `redeem(allShares, WALLET, WALLET)` with shares read immediately before, instead of `withdraw`, because `withdraw` on a rounded asset amount leaves dust shares.

**Selecting a vault**: tap row → set picked address → show position.

## Traps

- `netApy` can be null → render `—` not `NaN%`. Format as `${(apy*100).toFixed(2)}%` inside the `data-test="vault"` row text; row also carries `data-address="0x…"`.
- API addresses untrusted until `asset()` verified; drop rows that fail the check.
- Share decimals may differ from 6; all user-facing numbers go through `convertToAssets`/`formatUnits(x, 6)`.
- Approve exact amount only; one wallet request per action (approve then deposit are two txs the app can batch into one Safe user-op batch if the SDK/wagmi pattern used elsewhere does so; otherwise sequential).
- Guard: valid positive number, ≤ wallet USDC (deposit) / ≤ position (withdraw), vault chosen; else disable buttons or show short error.
- Refetch everything after any tx; show success in `data-test="result"`, and a short error on reject/cancel while staying usable.
- `data-test` names: `wallet-balance`, `vault` (rows), `position`, `amount`, `deposit`, `withdraw`, `max`, `result`. Number elements start with the number ("1.50 USDC").
- The vault addresses are only known at runtime, so no simulate was run against a concrete vault; the call sequences above are the library's verified ERC-4626 patterns (approve+deposit; withdraw; redeem-for-max).
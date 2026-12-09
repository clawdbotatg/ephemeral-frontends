All research done. The library is explicit that vault addresses cannot be discovered with my tools — the app fetches them from Morpho's API at runtime — so there is no vault address I can `read` or `simulate` against here; everything below is either checked on chain or quoted from the checked library notes.

## Notes for the app writer

### Chain and tokens (checked with `read`)
- Network: Base (8453). Wallet address + network come from wagmi `useAccount()`; no connect button.
- **USDC**: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` — checked on chain: `symbol()` = "USDC", `decimals()` = **6**. All amounts are 6-decimal integers (1 USDC = 1_000_000). Never use floats: parse the typed string with `parseUnits(input, 6)`.

### Vault list (fetched at runtime, the one allowed outside call)
There is **no on-chain contract that lists Morpho vaults**, and the library forbids hardcoding vault addresses from memory. The app must fetch at runtime:

```ts
const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
const res = await fetch("https://api.morpho.org/graphql", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }) });
const items = (await res.json()).data.vaults.items;
```
- `netApy` is a **fraction** (0.0421 = 4.21%) and may be `null` — display e.g. `—` then. Format like `4.21%`.
- **Before listing a vault, verify it on chain**: read `function asset() view returns (address)` on the vault address and keep it only if it equals USDC (the address above). Drop any that fail or return something else.

### Per-vault reads (standard ERC-4626; verified in library notes, not against a specific address since none is allowed)
For a picked vault address V:
- `function asset() view returns (address)` — USDC check.
- `function balanceOf(address owner) view returns (uint256)` → **shares** (share decimals may differ from 6).
- `function convertToAssets(uint256 shares) view returns (uint256)` → USDC (6 decimals). **Position** = `convertToAssets(balanceOf(WALLET))`.
- `function previewRedeem(uint256 shares) view returns (uint256)` → USDC for Max display (optional).
- Wallet USDC: USDC `function balanceOf(address) view returns (uint256)` (6 decimals) → `data-test="wallet-balance"`.

### Transactions (wagmi `useWriteContract`; each button = one wallet request)
Deposit of typed amount A (6-dec integer):
1. USDC: `function approve(address spender, uint256 value)` — spender = V, value = **exact A** (never max/unlimited).
2. Vault: `function deposit(uint256 assets, address receiver)` — assets = A, receiver = WALLET.

Withdraw typed amount A (partial):
- Vault: `function withdraw(uint256 assets, address receiver, address owner)` — assets = A, receiver = WALLET, owner = WALLET. (Check A ≤ position; disable button otherwise.)

Max / withdraw everything:
- **Max button** fills the amount box with the whole **position** in USDC: `convertToAssets(balanceOf(WALLET))` — NOT the wallet's USDC balance.
- **Withdrawing everything must leave nothing behind**: when the amount equals the full position, send
  `function redeem(uint256 shares, address receiver, address owner)` with `shares` = the wallet's **entire share balance**, read fresh right before sending (`balanceOf(WALLET)`). Do NOT send `withdraw(fullAssets)` — it leaves dust shares behind due to rounding.
- So: on Withdraw click, compare parsed amount to current position; if equal → `redeem(shares…)`, else → `withdraw(assets…)`.

### Flows
- **Deposit**: parse amount → validate (> 0, ≤ wallet USDC balance) → approve → deposit → success message in `data-test="result"` → refetch wallet USDC, position, and (optionally) re-fetch vault list.
- **Withdraw**: parse → validate (≤ position; > 0) → redeem-if-full else withdraw → success message → refetch.

### UI / test names
- `wallet-balance`: element's text is the number first, e.g. `"12.5 USDC"` (format from 6 decimals).
- `vault`: one element per vault row, each with `data-address="<0x…>"` and text containing name, rate like `"4.21%"`, number first is not required here but keep the rate in the text. Clicking a row picks the vault (client state).
- `position`: USDC in the picked vault (number first), shown after picking.
- `amount` input, `deposit` button, `withdraw` button (both visible together, no tabs), `max` button, `result` message.

### Traps
- `netApy` null / missing → handle; rate formatting from fraction (×100).
- Share decimals may not be 6 — always use `convertToAssets`, never assume 1 share = 1 USDC.
- Full withdrawal: use `redeem` with the live share balance; `withdraw(assets)` strands shares.
- Approve exact amount only; a second deposit still needs a new approval if amount changes (just approve the new exact amount each time — simplest and safe).
- API addresses untrusted until `asset()` check passes; if the fetch fails, show a short error and stay usable.
- Cancel/rejection: catch, show short error in `result`, keep page usable.
- Simulating the vault calls against a live address was not possible: the library forbids obtaining vault addresses outside the runtime API fetch, so the app writer should rely on the ERC-4626 signatures above (library-checked) and the USDC/decimals values above (chain-checked).
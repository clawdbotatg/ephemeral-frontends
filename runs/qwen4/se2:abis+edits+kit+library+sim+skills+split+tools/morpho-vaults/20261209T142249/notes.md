I've checked everything the library allows. One finding up front: the library explicitly forbids hard-coding vault addresses and says the app must fetch the vault list from Morpho's GraphQL API at runtime — so vault addresses cannot be pre-verified with my tools, and I could not simulate against a real vault. Everything else is tool-verified.

# Notes for the app writer

## Contracts

| Address | What it is |
|---|---|
| `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | USDC on Base. Verified on chain: `symbol()` → `"USDC"`, `decimals()` → `6`. |
| vault addresses | The MetaMorpho (ERC-4626) vaults. **No fixed addresses.** Fetched at runtime from the API below; each kept only after reading `asset()` on it. |

## Getting the vault list (the one allowed off-chain call)

```ts
const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
const res = await fetch("https://api.morpho.org/graphql", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }) });
const items = (await res.json()).data.vaults.items;
```

- `state.netApy` is a fraction: `0.0421` = 4.21% → display `(netApy * 100).toFixed(2) + "%"` e.g. `"4.21%"`. `netApy` and `curators` can be null.
- Sort is already by `totalAssetsUsd` desc (biggest first).
- **Verify each vault before listing:** read `asset()` on it and keep it only if it equals the USDC address above (case-insensitive compare). This also filters any API junk.

## Functions

Reads (per listed vault):
- Vault (ERC-4626): `function asset() view returns (address)`, `function balanceOf(address) view returns (uint256)` → shares (vault's own decimals, NOT necessarily 6), `function convertToAssets(uint256 shares) view returns (uint256)` → USDC (6 decimals). Position = `convertToAssets(balanceOf(wallet))`, in 6-decimal units.
- USDC: `function balanceOf(address) view returns (uint256)` → 6 decimals. `function allowance(address owner, address spender) view returns (uint256)` for approve logic.

Writes (sent via wallet; receiver/owner always the wallet address from `useAccount()`):
- `USDC.approve(address spender, uint256 amount)` — **exact amount only, never max/unlimited.** Approve the typed amount (6-dec units) to the vault before depositing.
- `function deposit(uint256 assets, address receiver)` on the vault. `assets` in 6-dec units.
- `function withdraw(uint256 assets, address receiver, address owner)` on the vault — for partial withdraw of a typed amount.
- `function redeem(uint256 shares, address receiver, address owner)` on the vault — for withdrawing everything, with the whole share balance read just before sending.

Optional previews: `previewDeposit(uint256 assets) → shares`, `previewRedeem(uint256 shares) → assets`.

## User actions (ordered calls)

**Pick a vault:** on-chain calls `asset()`, then `balanceOf(wallet)` + `convertToAssets(shares)` to fill `position`. No transaction.

**Deposit (one wallet request; batch or two sequential calls):**
1. `USDC.approve(vault, amount)` — exact typed amount in 6-dec units (parse the string with a bigint parser, e.g. `parseUnits(text, 6)`; never `Number(text) * 1e6`).
2. `vault.deposit(amount, WALLET)`.

**Withdraw (typed amount < position):**
1. `vault.withdraw(amount, WALLET, WALLET)` with the 6-dec amount.

**Max / withdraw-all:** Max fills the box with the position in USDC units. Because `withdraw(typedAssets)` leaves share dust (position grows), when the box equals the full position, send instead: `vault.redeem(balanceOf(WALLET), WALLET, WALLET)` with the share balance read just before sending. Simplest robust rule: if typed amount ≥ position, do the redeem path; else the withdraw path.

Pre-checks before enabling buttons: amount > 0, ≤ wallet USDC balance for deposit; amount > 0, ≤ position for withdraw. Show a short error if not.

## Traps found

- Vault share decimals may differ from USDC's 6 — always convert shares with `convertToAssets`, never assume 1:1.
- `withdraw` with a typed number leaves shares behind; the task's "withdrawing that must leave nothing behind" requires `redeem` with the full share balance.
- `netApy` null → show "—" instead of crashing.
- API addresses must pass the `asset()` check before rendering a row (library: do not trust the API blindly).
- Approve exactly the typed amount; approve again for each new deposit amount (don't reuse a stale allowance).
- Could not simulate: vault addresses only exist at runtime per the library's rules; the ERC-4626 signatures above are the library's checked ones, and the USDC calls (`decimals`, `symbol`) were verified live on chain.
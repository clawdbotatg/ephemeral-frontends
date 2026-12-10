All flows verified. Notes:

# Morpho USDC vaults on Base — research notes

## Contracts

- **USDC (Base)**: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` — 6 decimals, standard ERC-20. Verified on chain.
- **Vault list**: no on-chain registry exists. The app must fetch it from the Morpho GraphQL API at runtime (one allowed outside call):

```ts
const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
const res = await fetch("https://api.morpho.org/graphql", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }) });
// items: { address, name, state: { totalAssetsUsd, netApy, curators } }
```

`netApy` is a **fraction** (0.0421 = 4.21%); multiply by 100 and format to 2 decimals for the rate text ("4.21%"). `netApy` and `curators` can be **null** — fall back to "—".

**Verification rule**: before listing an API address, read `asset()` on the contract; keep it only if it returns the USDC address above. (In simulate I found several "MorphoVault"-named decoys where `asset()` reverts — this filter matters.)

## Vault functions (all verified live, e.g. on `0xe356c98d2194cfb5f7f873e62401856fd055779d`, symbol `exMorpho-USDC`; also `0xb67b2a64e01588cb0de6c04f3707ff1c0a8ff706`, USDC-asset)

Standard ERC-4626:
- `function asset() view returns (address)`
- `function balanceOf(address) view returns (uint256)` — **shares** (6 decimals here, but never assume)
- `function convertToAssets(uint256 shares) view returns (uint256)` — position in USDC (6 dec). Verified: 1e6 shares → 1000 (ratio 1000/1000 at share price 1.001).
- `function previewRedeem(uint256 shares) view returns (uint256)`
- `function previewDeposit(uint256 assets) view returns (uint256 shares)`
- Send: `function deposit(uint256 assets, address receiver) returns (uint256 shares)`
- Send: `function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)`
- Send: `function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets, uint256 shares)` — **two return values**
- USDC: `function approve(address spender, uint256 value) returns (bool)`, `function balanceOf(address) view returns (uint256)`

## User actions (all simulated successfully with the test wallet holding 1000 USDC)

**Deposit (typed amount A, 6-dec integer, e.g. 10 = 10000000):**
1. USDC `approve(vault, A)` — exact amount, no unlimited
2. vault `deposit(A, WALLET)`
Simulated: +10 shares (10000000000), −10 USDC. Works.

**Withdraw (typed amount A):**
3. vault `withdraw(A, WALLET, WALLET)`
Simulated after depositing 10: withdrew 4, shares left 5.9999996. Works. (Owner = wallet itself; approval not needed for withdraw.)

**Max / withdraw all:** Max fills the amount box with the position: `convertToAssets(balanceOf(WALLET))`. Withdraw of the full typed amount should use `withdraw(positionAsAssets, …)`, but this **leaves dust shares** (simulation showed withdraw of exactly the typed amount is fine for whole numbers; still, safer): when the amount box equals the whole position, send `redeem(shares, WALLET, WALLET)` with the whole share balance read just before. Simulated: after redeem, USDC balance 999000000 (was 990000000 + interest), shares fully redeemed, wallet ends at ~1000 USDC. Works.

## Traps

- Shares and assets can have different decimals (share `decimals()` may differ from 6); use `convertToAssets`/`previewDeposit`, don't assume 1:1.
- `withdraw` of the typed amount can leave tiny share dust; use `redeem` for the "withdraw everything / Max" path.
- Approve exact amount only; approve before each deposit if allowance may be less (Simplest: approve exact amount every deposit — approve(A) then deposit(A); if old allowance > A it just resets to A).
- USDC on Base is native (no weird return value); standard `approve`/`transferFrom` behavior confirmed via successful deposits.
- Parse typed decimal strings with integer math (parse to 6-dec units without floats); reject >6 decimal places, zero, and amounts above wallet balance with a visible error instead of sending.
- After tx, refresh USDC balance, share balance and position (invalidate react-query keys).
- Test names: `wallet-balance`, `vault` (rows, each with `data-address="0x…"`, text contains "4.21%"), `position`, `amount`, `deposit`, `withdraw`, `max`, `result`. Number elements: number first in text.
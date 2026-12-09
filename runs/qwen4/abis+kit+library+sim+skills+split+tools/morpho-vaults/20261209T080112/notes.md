I have enough. The library explicitly says vault addresses come from Morpho's API at runtime and must not be taken from memory or hunted for with tools, and my memory-guess attempts correctly came back as "no contract". Writing notes now.

```
Notes for the app author — USDC yield on Morpho vaults (Base)

CONTRACTS (verified)
- Base USDC: 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 — verified on chain: symbol() = "USDC", decimals() = 6.
- Vault contracts: NONE hardcoded. There is no on-chain registry of Morpho vaults (checked; addresses guessed from
  memory returned "no contract"). The library says: fetch the list from Morpho's API at runtime; this single
  non-chain fetch is allowed.

VAULT LIST — runtime fetch
POST https://api.morpho.org/graphql
query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}
variables: { c: [8453], a: ["0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"], n: 6 }
Response path: data.vaults.items[] → { address, name, state: { totalAssetsUsd, netApy, curators } }.
- netApy is a FRACTION: 0.0421 means 4.21%. Render as (netApy*100).toFixed(2)+"%" → "4.21%". netApy or curators may be
  null → fall back to "—" / hide curator, never crash.
- Do NOT trust API addresses blindly: for each item, on-chain read asset(); keep only rows where
  asset() == 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913. Drop others silently.

PER-VAULT / ERC-4626 READS (all via wallet SDK's chain reads)
- function asset() view returns (address)                    → must equal USDC
- function balanceOf(address owner) view returns (uint256)   → SHARES, not USDC
- function convertToAssets(uint256 shares) view returns (uint256) → USDC (6 dec); this is the `position`
- function previewRedeem(uint256 shares) view returns (uint256 assets)  (optional; same units)
- USDC: function balanceOf(address) view returns (uint256) → 6 decimals (the `wallet-balance`)

TRANSACTIONS (one wallet request per action; batch approve+deposit in ONE batch)
Deposit(amount in whole coins → parseString-based uint60, 6 dec; never Number()*1e6):
  Batch:
   1. USDC.function approve(address spender, uint256 amount) — spender = vault, amount = EXACT typed amount
      (not MaxUint256)
   2. Vault.function deposit(uint256 assets, address receiver) — assets = same amount, receiver = WALLET
Withdraw some (typed amount, must be ≤ position and > 0):
  1. Vault.function withdraw(uint256 assets, address receiver, address owner)
     assets = typed amount, receiver = WALLET, owner = WALLET
Withdraw max (the Max button fills the box with the position = convertToAssets(shares); withdrawing that must leave
nothing behind → use redeem with the whole share balance, read fresh right before sending):
  1. Vault.function redeem(uint256 shares, address receiver, address owner)
     shares = balanceOf(WALLET) read just before signing, receiver = WALLET, owner = WALLET.
     withdraw() with a typed number leaves dust shares behind — do not use withdraw for max.

CAVEAT (be honest in UI/review): these tx calls are the library's checked ERC-4626 patterns, but they could NOT be
run through `simulate` here — no vault address exists offline (API-only, and guessing addresses from memory fails).
The simulate tool needs a concrete vault; if a later step provides a live vault address from the API response, run
in simulate, from the wallet: [USDC.approve(vault, amount)] + [vault.deposit(amount, WALLET)] with give
{USDC: "..."}, then [vault.withdraw(...)] or [vault.redeem(shares, WALLET, WALLET)], and read balanceOf/
convertToAssets afterwards.

UI NOTES
- data-test="wallet-balance": number first, e.g. "12.5 USDC".
- data-test="vault" rows: each carries data-address="0x…", text includes name and rate "4.21%".
- data-test="position": number first (USDC in picked vault).
- data-test="amount" input; data-test="deposit" and data-test="withdraw" both visible together (no tabs);
  data-test="max"; data-test="result".
- Guard before sending: valid positive amount with ≤6 decimals, ≤ wallet USDC balance for deposit,
  ≤ position for withdraw; disable button + short message otherwise. Max disabled when position == 0.
- After success: show result in data-test="result", invalidate all queries (balance, shares→position).
- On user cancel / revert: short error, page stays usable.
- Parsing amounts: use BigInt/string math, e.g. parse integer part and fractional part (pad to 6 digits, reject
  >6 fraction digits). Never parseFloat.
```
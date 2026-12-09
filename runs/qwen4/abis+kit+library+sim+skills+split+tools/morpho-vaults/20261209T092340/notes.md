## Notes for the app writer

**Environment:** Base (chain id 8453). Reads/writes go through the wallet (Safe). One external fetch (Morpho API) is allowed for the vault list.

**Token (verified on chain):**
- USDC: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, verified: `symbol()` = "USDC", `decimals()` = 6, `balanceOf(address)` works. All amounts are 6-decimal integers (1 USDC = 1_000_000).
- USDC ABI (standard ERC-20): `function balanceOf(address) view returns (uint256)`, `function allowance(address owner, address spender) view returns (uint256)`, `function approve(address spender, uint256 value) returns (bool)`, `function decimals() view returns (uint8)`, `function symbol() view returns (string)`.

**Vault list — no on-chain registry exists; do NOT hardcode vault addresses (library forbids it).** At runtime, fetch:

```ts
const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
const res = await fetch("https://api.morpho.org/graphql", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }) });
```
Response: `data.vaults.items[]` with `{address, name, state:{totalAssetsUsd, netApy, curators}}`. `netApy` is a **fraction** (0.0421 → show "4.21%", format `Number(netApy)*100).toFixed(2)`); it can be null (show "—"). **Filter:** for each item, read `asset()` on the vault through the wallet and keep it only if the result equals the USDC address above (guard the call in try/catch). Sort by `totalAssetsUsd` desc (API already does).

**Vault functions (ERC-4626; Morpho vaults are standard — no vault-specific calls needed):**
- `function asset() view returns (address)`
- `function balanceOf(address) view returns (uint256)` — shares (share decimals may differ from 6; never display raw)
- `function convertToAssets(uint256 shares) view returns (uint256)` — shares → USDC (6 decimals). **This is the `position` and the Max value.**
- `function totalAssets() view returns (uint256)` — optional sanity
- `function deposit(uint256 assets, address receiver) returns (uint256 shares)` — state-changing; `assets` in 6-dec
- `function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)` — state-changing; withdraws `assets`
- `function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)` — state-changing; redeems `shares`

**User actions (each = one wallet request):**
1. **Deposit(amount)** — one batch of 2 calls:
   - `USDC.approve(vault, amountWei)` — exact amount only, never MaxUint256 (rule: never unlimited)
   - `vault.deposit(amountWei, WALLET)`
   - Preflight: `amountWei` parseable, > 0, ≤ wallet USDC balance; otherwise disable button / show error.
2. **Withdraw(amount)** — single call: `vault.withdraw(amountWei, WALLET, WALLET)`. Preflight: amountWei ≤ position (convertToAssets of shares); error if over.
3. **Max button** — fills the box with the **position** (`convertToAssets(balanceOf(WALLET))`, 6-dec → whole coins), not the wallet balance. Withdrawing that number uses `withdraw` and may leave dust shares; to truly leave nothing, when the box equals the full position (or always when user taps Withdraw with the full amount — simpler: always give Withdraw full-position via `redeem` only when amount == full position) send `vault.redeem(shares, WALLET, WALLET)` with the share balance read immediately before. Safest rule: if amountWei == position (or box empty and position exists), use `redeem(balanceOf(WALLET), WALLET, WALLET)`; otherwise `withdraw`.

**Simulation not performed:** every vault address is fetched at runtime; the library forbids writing vault addresses from memory or hunting them with tools, so no concrete vault existed to simulate against. Calls above are the standard ERC-4626 sequence the library itself checked ("Deposit: coin.approve(vault, amount) then deposit(assets, receiver), one batch"; "Withdraw everything: redeem(shares, receiver, owner) with whole share balance, read just before sending").

**Traps:**
- netApy can be null; format it yourself (it is 0.0421, not 4.21).
- Share decimals ≠ USDC decimals on some vaults — never show shares directly; convert with `convertToAssets`.
- `withdraw` with a typed number never empties the vault (shares/rounding); `redeem` with the full share balance does.
- Parse user input as strings (e.g. split on ".", `whole*1e6 + frac*10^(6-len)`) — never `parseFloat` into an on-chain amount.
- Read `allowance` after failures; a stale approve may exceed or under-cover. Always re-approve the exact amount each deposit (batch includes approve).
- If the user cancels in the Safe, catch the error, show a short message, keep the app usable, and refetch balances.
- After any tx: show success in `result` and invalidate queries for USDC balance, vault share balance, position, allowance.
- Wallet address comes from the Safe Apps SDK (`safeAppsSdk.getInfo()`), not `window.ethereum`.

**data-test attributes:** `wallet-balance` (e.g. "1.5 USDC", number first), `vault` rows with `data-address="0x…"` and text containing the rate "4.21%", `position`, `amount` input, `deposit`, `withdraw`, `max`, `result`.
## Notes for the app writer

### Addresses (all Base, chain 8453)
- **USDC** `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, **6 decimals** (read: balanceOf of wallet returned 20000000 for 20 USDC).
- **Aave v3 Pool** `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`. aToken (position) aUSDC `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB` (6 dec, read from `getReserveData` field 8).
- **Compound v3 USDC Comet** `0xb125E6687d4313864e53df431d5425969c15Eb2F`. Position = `comet.balanceOf(wallet)` (6 dec).
- **Morpho vaults**: no address is known/valid. The one address I tried (`0x86AB1C62A8bf868E1b3E1ab87d587Aba6fbCbDC5`, taken from the Aave reserve struct) is **not** a vault: `asset()`, `decimals()`, `convertToAssets` all revert. The app **must fetch the list from the Morpho API at runtime** (allowed outside call) — copy exactly from the library:

```ts
const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
const res = await fetch("https://api.morpho.org/graphql", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }) });
const items = (await res.json()).data.vaults.items; // netApy is a fraction (0.0421 = 4.21%), may be null
```
Before listing a vault, read `asset()` on it and keep it only if it equals USDC (lowercase compare). If the API fails, show a short error but keep the Aave/Compound rows.

### Functions

Reads
- `USDC.balanceOf(address) → uint256` (6 dec) → `wallet-balance`.
- Aave rate: `Pool.getReserveData(address) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))`, rate = field `[2]` (currentLiquidityRate, ray): `Number(rate)/1e27` → fraction. Verified today: 0.07237 = 7.24%.
- Compound rate: `u = Comet.getUtilization() → uint256` (18 dec), then `r = Comet.getSupplyRate(u) → uint256` (per second, 18 dec): `Number(r)/1e18*31_536_000` → fraction. Verified: u=675961704392976684, r=771645780 → 2.43%. Do not pass 0 (returns 0).
- Morpho rate: `netApy` from the API (fraction; null → show "—", sort last).
- Positions: `aUSDC.balanceOf(w)`, `Comet.balanceOf(w)`, and for vaults `vault.convertToAssets(vault.balanceOf(w))` (6 dec) → `position`.

Sends
- `USDC.approve(address,uint256)` — exact amount each time, never unlimited.
- Aave: `supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` (referral 0, onBehalfOf = wallet). Withdraw all: `withdraw(address asset, uint256 amount, address to)` with `maxUint256` (position grows, typed number leaves dust).
- Compound: `supply(address asset, uint256 amount)`, `withdraw(address asset, uint256 amount)` with `maxUint256` for all.
- Vault (ERC-4626): `deposit(uint256 assets, address receiver) → uint256 shares`; partial `withdraw(uint256 assets, address receiver, address owner)`; **Max/full withdraw must be `redeem(shares, receiver, owner)`** with the whole `balanceOf(w)` shares read just before sending (withdraw of the typed amount leaves shares behind).

### User actions (call order)
**Deposit (one batch, one signature):** `USDC.approve(place, amount*1e6)` then `supply` / `deposit` on place.
**Withdraw some:** Aave/Compound: `withdraw(asset, amount*1e6, wallet)`. Vault: `withdraw(amount*1e6, wallet, wallet)`.
**Max / withdraw everything:** read position (for a vault: share balance), then batch: for Aave/Compound `withdraw(asset, maxUint256, wallet)`; for a vault `redeem(allShares, wallet, wallet)`.
Max button: fills the box with `convertToAssets(balanceOf(wallet))` (Aave: aUSDC balance; Compound: comet.balanceOf) for the picked place, not the wallet USDC balance.

### Verified in simulate (20 USDC given, one wallet)
- Batch approve(10 USDC)+`Aave.supply(USDC,10000000,WALLET,0)` → works; wallet got 9.999999 aUSDC.
- Batch approve(1 USDC)+`Comet.supply(USDC,1000000)` → works; got 0.999998 cUSDCv3.
- `USDC.approve` to the Aave/Compound pool and to the bogus 4626 address both work; only the vault `deposit` reverted (not a vault).
- Earlier run: `supply` with 1,000,000,000 (1000 USDC) reverted "transfer amount exceeds balance" → check balance before sending, disable the button.

### Traps
- All amounts are 6-decimal USDC; parse user text ("1.5") with a string routine (`BigInt(intPart)*10n**6n + pad(fracPart)`) — never `parseFloat`/`*1e6` in floats.
- Approve exactly the amount typed; re-approve before every transaction (allowance is spent).
- Aave/Compound "withdraw all" needs `maxUint256`, a vault needs `redeem` of all shares; a typed amount leaves dust/shares.
- Rates: Aave ray /1e27, Compound per-second 18-dec ×31,536,000, Morpho already a fraction. Sort rows best-rate first; `source` rows carry `data-id` (`aave`, `compound`, or the vault address) and text like "7.24%".
- Show rate/numbers as number-first text ("4.21%").
- Vault API can fail or return `netApy: null`; degrade gracefully.
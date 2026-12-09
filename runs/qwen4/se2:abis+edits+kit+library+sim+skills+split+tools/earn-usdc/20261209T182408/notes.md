Notes for the app writer (everything below was checked with the tools or read from the library).

**Addresses (Base, chain 8453)**
- USDC: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` — 6 decimals. Wallet balance via `balanceOf(address)`, raw 6-dec units.
- Aave v3 Pool: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`. Position token aUSDC: `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB` (`balanceOf` = USDC position, grows continuously).
- Compound v3 USDC market (Comet): `0xb125E6687d4313864e53df431d5425969c15Eb2F`. Position = `balanceOf(wallet)` in USDC (6 dec).
- Morpho vaults: **no address is known statically** — there is no on-chain registry and the library forbids writing vault addresses from memory or guessing them. The app must fetch them at runtime (the one allowed outside call):

```ts
const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
// POST https://api.morpho.org/graphql, variables { c: [8453], a: [USDC], n: 6 }
// netApy is a fraction (0.0421 = 4.21%), may be null; netApy null → skip or show "—".
// Before listing each returned vault, read asset() on it and keep only if it equals USDC.
```

**Reads (verified)**
- Aave rate: `function getReserveData(address) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))` on the pool with USDC. Field `[2]` = currentLiquidityRate, ray (1e27): `Number(r)/1e27*100` = percent. Read live: 0.0421 → "4.21%". Field `[8]` is the aToken address (matches above).
- Compound rate: `function getSupplyRate(uint256) view returns (uint256)` — per second, 18 dec. Read live: `getUtilization()` → `680130363758558599`, `getSupplyRate(that)` → `776404524`. APY = `Number(r)/1e18*31_536_000` ≈ 2.45%. (`getSupplyRate(1)` returns 0 — never pass 1.)
- Morpho vault (ERC-4626): `asset()`, `balanceOf(address) → shares`, `convertToAssets(uint256 shares) → USDC` (position).

**User actions**

Deposit (Aave or Compound):
1. `function approve(address spender, uint256 value) returns (bool)` on USDC, exact amount (6 dec), spender = pool/comet.
2. Aave: `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` with (USDC, amount, WALLET, 0). Compound: `function supply(address asset, uint256 amount)` with (USDC, amount).

Morpho deposit: approve(vault, amount), then `function deposit(uint256 assets, address receiver) returns (uint256)` with (amount, WALLET).

Withdraw (typed amount):
- Aave: `function withdraw(address asset, uint256 amount, address to)` (USDC, amount, WALLET).
- Compound: `function withdraw(address asset, uint256 amount)` (USDC, amount).
- Morpho: `function withdraw(uint256 assets, address receiver, address owner)` (assets, WALLET, WALLET).

Withdraw all (Max):
- Aave/Compound: same withdraw with `maxUint256` — takes everything, no dust.
- Morpho: `function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets, uint256 shares)` with the whole share balance read just before sending. `withdraw(maxUint256)` is not safe on 4626.

**Test names / semantics**
- `wallet-balance`: USDC.balanceOf(wallet), format 6-dec.
- `source`: one element per row, `data-id` = `aave`, `compound`, or the Morpho vault address (lowercase). Text must contain the rate, e.g. "4.21%". Sort rows best rate first — note Morpho rows arrive async, so re-sort when the fetch lands.
- `position`: Aave aUSDC.balanceOf / comet.balanceOf / vault.convertToAssets(vault.balanceOf), 6-dec.
- `max` fills the box with the **position**, not the wallet balance. For Morpho, converting shares→assets can lose dust; filling with the position and withdrawing with `redeem(all shares)` leaves nothing — that's fine; the Max-filled box amount is display only for Morpho, actual withdraw uses redeem.
- `result`: success/error message after each tx; on success refresh all reads (positions, balances) via query invalidation.

**Traps**
- Aave rate field is index [2] of the big tuple, not a named field in this ABI.
- Compound rate is per-second 18-dec; multiply by 31,536,000; `getSupplyRate(1)` = 0.
- Morpho `netApy` can be null; API addresses must be verified with `asset()`; share decimals may differ from 6.
- Approve exact amounts, parse typed strings with `parseUnits(s, 6)` — never floats.
- Aave/Compound positions grow each second → only maxUint256 withdraw is exact.
Notes for the writer (everything below checked with the tools or read from the library):

**Chain:** Base (8453). Wallet address and network come from the Safe Apps SDK; the app uses `treatAsAcceptedProvider` / `window.safeApps`.

**Token**
- USDC: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, 6 decimals. Read `balanceOf(wallet)` for `wallet-balance`; display with 6-dec parsing (whole coins typed, parse ×10^6 in integer math, e.g. `BigInt(Math.round(parseFloat))`-style is forbidden for floats — use `parseUnits` from viem).

**Three (or more) places, sorted by rate, best first**

1. Aave v3 — `data-id="aave"`, name "Aave"
   - Pool: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`
   - Rate: `getReserveData(USDC)` → tuple; field `[2]` is `currentLiquidityRate` in ray. `% = Number(rate)/1e25` (e.g. 421000000000000000000000000 → 4.21%). Checked live: returns a value; aUSDC = `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB`.
   - Position (`position`): `aUSDC.balanceOf(wallet)` in USDC (6 dec, grows over time).

2. Compound v3 — `data-id="compound"`, name "Compound"
   - Comet: `0xb125E6687d4313864e53df431d5425969c15Eb2F`
   - Rate: `u = getUtilization()`, then `getSupplyRate(u)` per second, 18 dec. `% = Number(r)/1e16 × 31536000 / 100`... precisely: `Number(r) / 1e18 * 31_536_000` = percent? Checked: r = 771947960 → 771947960/1e18×31536000 ≈ 0.0243% /s → ×... use `Number(r)/1e18 * 31_536_000 * 100` for percent → ≈ 2.43%. (Formula from library: `Number(r)/1e18 * 31_536_000` gives the fraction; ×100 = %.)
   - Position: `comet.balanceOf(wallet)` in USDC (6 dec). Note: it's a base unit that tracks USDC directly (shares = USDC here, but just call it USDC).

3. Morpho USDC vaults — `data-id = vault address`, name from API
   - No contract lists them; fetch at runtime from Morpho GraphQL (the one allowed outside call):
     `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}` with `c:[8453], a:[USDC], n:6`, POST to `https://api.morpho.org/graphql`.
   - `netApy` is a fraction (0.0421 = 4.21%); may be null. Before listing, verify `asset()` on the vault equals USDC; drop it if not.
   - Position: shares `balanceOf(wallet)`, then `convertToAssets(shares)` → USDC (6 dec).

**Rows:** each `data-test="source"` element carries `data-id` and text containing the rate, e.g. "Aave 4.21%". Click selects a row.

**Actions** (one batch each via `safeApps.sendTransaction` with a transaction array):

- Deposit (typed amount, exact approve):
  - Aave: `USDC.approve(pool, amount)` then `pool.supply(USDC, amount, wallet, 0)` — signature `supply(address,uint256,address,uint16)`.
  - Compound: `USDC.approve(comet, amount)` then `comet.supply(USDC, amount)` — `supply(address,uint256)`.
  - Morpho: `USDC.approve(vault, amount)` then `deposit(amount, wallet)` — `deposit(uint256,address)`.
- Withdraw typed amount: same approve + `pool.withdraw(USDC, amount, wallet)` / `comet.withdraw(USDC, amount)` / `vault.withdraw(amount, wallet, wallet)` — `withdraw(uint256,address,address)`.
- Max button: fills box with the **position** (`position` value), not wallet balance.
- Withdraw max (must leave nothing): Aave `withdraw(USDC, maxUint256, wallet)` (position grows); Compound `withdraw(USDC, maxUint256)`; Morpho `redeem(shares, wallet, wallet)` with share balance read just before sending — `redeem(uint256,address,address)`. If amount box = max, send these full-withdraw forms.
- Simulated successfully: Aave approve+supply (15 USDC), Compound approve+supply, Compound approve+withdraw+approve(0). (Aave full withdraw with maxUint256 per library; Morpho per library — could not simulate, no vault address available offline.)

**Traps**
- Approve only after checking wallet's USDC ≥ amount and amount > 0; disable buttons otherwise. Approve the exact amount; after deposit you may re-approve to 0.
- Compound's `withdraw` failed in my first sim because there wasn't enough deposited — always check position ≥ amount client-side.
- Aave supply returned 14.999999 vs 15 (rounding in the token); don't assert exact equality.
- Rates: Aave ray (÷1e27 = fraction), Compound per-second 18 dec, Morpho netApy fraction. Display all as `x.xx%`.
- Cancel/refusal: catch and show short error in `result`.
- After a tx lands: invalidate/refetch all reads (balances, positions) and show success in `result`.
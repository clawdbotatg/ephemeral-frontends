## Notes for the app writer

**Chain**: Base (8453), via Safe Apps SDK. **USDC**: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, 6 decimals (checked `decimals()` = 6). All amounts below in 6-decimal units unless noted.

**Contracts**
- Aave v3 Pool: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`; aToken aBasUSDC: `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB` (this is the position token, read via `balanceOf`).
- Compound v3 Comet (USDC market): `0xb125E6687d4313864e53df431d5425969c15Eb2F` (proxy; `balanceOf` on it = position in USDC).
- Morpho USDC vaults: no registry contract. The app must fetch the list at runtime (the one allowed outside call):
  ```ts
  const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
  // POST https://api.morpho.org/graphql, variables { c:[8453], a:[USDC], n:6 }
  ```
  `netApy` is a fraction (0.0421 = 4.21%); may be null. Before listing a vault, read `asset()` on it (ERC-4626) and keep only if it equals USDC.

**Rate reads (checked live today)**
- Aave: `function getReserveData(address) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))` on the pool with USDC. `currentLiquidityRate` is field index **2**, ray units: `Number(rate)/1e27` (today 3.16%).
- Compound: `function getUtilization() view returns (uint256)` then `function getSupplyRate(uint256) view returns (uint64)` — per-second, 18 decimals: `Number(r)/1e18*31_536_000` (today ~2.13%).

**Wallet balance**: `USDC.balanceOf(wallet)`.

**Position reads**: Aave → aToken `balanceOf(wallet)` (USDC units, 6 dec). Compound → `comet.balanceOf(wallet)` (USDC units). Morpho vault → `balanceOf(wallet)` = shares, then `convertToAssets(shares)` = USDC.

**Functions to send** (signatures verified; `maxUint` = 2^256−1):
- Aave: `function approve(address,uint256) returns (bool)` on USDC; `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` (referral 0); `function withdraw(address asset, uint256 amount, address to)`.
- Compound: `function supply(address asset, uint256 amount)`; `function withdraw(address asset, uint256 amount)`.
- Morpho (ERC-4626): `function deposit(uint256 assets, address receiver)`; partial `function withdraw(uint256 assets, address receiver, address owner)`; full `function redeem(uint256 shares, address receiver, address owner)`.

**Simulated flows (all worked)**
- Deposit Aave: batch [USDC.approve(pool, amount), pool.supply(USDC, amount, WALLET, 0)] → got aBasUSDC.
- Deposit Compound: batch [USDC.approve(comet, amount), comet.supply(USDC, amount)] → cUSDCv3 balance up.
- Withdraw-all Aave: [pool.withdraw(USDC, maxUint, WALLET)] → aToken balance exactly 0.
- Withdraw-all Compound: [comet.withdraw(USDC, maxUint)] → balance exactly 0.
- Morpho deposit/withdraw: not simulated (vault addresses only exist at runtime from the API). Use the standard ERC-4626 pattern above.

**Rules to apply**
- Exact approve amount = the typed amount, never unlimited; approve + deposit in ONE batch (one signature).
- Max button fills position, not balance: Aave/Compound → `convertToAssets`-style: just the aToken/Comet balance; Morpho → `convertToAssets(balanceOf(wallet))`. For Morpho "withdraw all that leaves nothing" use `redeem(whole share balance, WALLET, WALLET)`, reading shares just before sending; partial uses `withdraw`. For Aave/Compound max withdraw, send maxUint (typed leaves dust).
- Parse user input "1.5" with integer math: split on ".", `BigInt(int)*10n**6n + BigInt(frac padded to 6)`; reject >6 decimals or non-numeric. Compare against balance before enabling Deposit/Withdraw.
- Sort rows by rate desc; `data-test="source"` per row with `data-id` = `aave` | `compound` | vault address; text like "3.16%".
- Refresh all reads after a batch lands; show success/error in `data-test="result"`; catch Safe errors (rejection) and show a short message, keep UI usable.

**Traps**
- Aave rate is field [2] of a 15-field tuple — index errors give nonsense; verified value 31602103450756771399665271 = 3.16%.
- Compound supply rate needs getUtilization() first; getSupplyRate(0) returns 0.
- Morpho `netApy` null → show "—"; never trust API addresses without `asset()` check.
- Do NOT withdraw Aave/Compound with a typed number for Max (dust); use maxUint.
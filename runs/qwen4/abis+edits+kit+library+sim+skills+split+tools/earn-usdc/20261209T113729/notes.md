Notes for the app writer (everything below was read or simulated on Base, chain 8453).

**Addresses**
- USDC (6 decimals): `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`
- Aave v3 Pool: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`; aUSDC (position): `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB` (6 dec)
- Compound v3 Comet (USDC market): `0xb125E6687d4313864e53df431d5425969c15Eb2F`; position = `comet.balanceOf(wallet)`, 6 dec
- Morpho vaults: no on-chain list. The app must fetch the list at runtime (only allowed outside call), per library:
  POST `https://api.morpho.org/graphql`, query
  `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy}}}}`,
  variables `{c:[8453], a:[USDC], n:6}`. `netApy` is a fraction (0.0421 = 4.21%), may be null.
  Before listing a vault, read `asset()` on it and keep it only if it equals USDC (address above). I could not simulate a vault tx (no address available to the tools); use standard ERC-4626 calls as below and treat them as library-verified only.

**Reads (all verified)**
- `function balanceOf(address) view returns (uint256)` on USDC, aUSDC, comet → 6-dec units.
- Aave rate: on the pool use the ABI's real getter
  `function getReserveData(address asset) view returns ((uint256 configuration, uint128 liquidityIndex, uint128 currentLiquidityRate, uint128 variableBorrowIndex, uint128 currentVariableBorrowRate, uint128 currentStableBorrowRate, uint40 lastUpdateTimestamp, uint16 id, address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress, address interestRateStrategyAddress, uint128 accruedToTreasury, uint128 unbacked, uint128 isolationModeTotalDebt) res)`
  with USDC. Rate = field `currentLiquidityRate`, ray (27 dec): `Number(rate)/1e27` = fraction; ×100 → "3.27%" (live today 3.2696%). Trap: with a wrong ABI that puts `id` at index 3, index 2 is `treasuryIndex`, NOT the rate — use the named fields above.
- Compound rate: `function getUtilization() view returns (uint256)` then `function getSupplyRate(uint256 utilization) view returns (uint256)`; result is per-second, 18 dec: fraction = `Number(r)/1e18*31_536_000`. Verified: util 0.676 → 5.70776e8 → ≈1.80%? (Number(570776255)/1e18*31536000 ≈ 0.018 → "1.80%"). Use exactly this formula.
- Morpho vault rate: `state.netApy` from the API only (no on-chain APY).

**Position reads**: Aave/Compound = `balanceOf` on aUSDC/comet (6 dec). Morpho vault: `balanceOf(w)` = shares, then `convertToAssets(shares)` → USDC (6 dec).

**User actions (verified in simulate)**
- Amounts: parse typed string with bigint math only (×1e6, no floats). Approve the exact typed amount, never more.
- Deposit (one batch): `function approve(address,uint256) returns (bool)` on USDC(spender = target) then supply:
  - Aave: `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` (USDC, amount, wallet, 0)
  - Compound: `function supply(address asset, uint256 amount)`
  - Vault: `function deposit(uint256 assets, address receiver)` (not simulated here)
- Withdraw typed amount (one call, no approve):
  - Aave: `function withdraw(address asset, uint256 amount, address to) returns (uint256)`
  - Compound: `function withdraw(address asset, uint256 amount)`
  - Vault: `function withdraw(uint256 assets, address receiver, address owner)`
- Max / withdraw-all must leave nothing:
  - Aave: withdraw with `type(uint256).max` — verified works, ends at 0.
  - Compound: withdraw with the exact position balance just read (`balanceOf`); maxUint256 also verified to work and leaves 0 (a second withdraw reverts `NotCollateralized`, which is fine — position is 0).
  - Vault: `function redeem(uint256 shares, address receiver, address owner)` with the full share balance read just before sending (typed withdraw leaves shares).
- Disable buttons when: no selection, amount ≤ 0, amount > wallet USDC (deposit), position = 0 (withdraw/max), or amount > position (withdraw). Parse failure → error text, no tx.

**Traps**
- Aave getReserveData ABI mismatch (see above).
- Compound supply of more than wallet balance reverts `ERC20: transfer amount exceeds balance` — check balance first.
- Interest accrues; withdraw-all via max/exact-balance re-read at send time; for Aave/Compound a typed withdraw-all leaves ~1 unit dust.
- On wallet refusal/cancel: catch, show short error in `result`, stay usable; refresh reads after success.
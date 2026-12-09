## Notes for the app writer

### Tokens & contracts (all checked on Base, 8453)

| Address | What |
|---|---|
| `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | USDC, **6 decimals** |
| `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5` | Aave v3 Pool (USDC market) |
| `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB` | aUSDC — Aave position token |
| `0xb125E6687d4313864e53df431d5425969c15Eb2F` | Compound v3 "Comet" (USDC market) |
| Morpho vaults | **No on-chain registry.** Fetch at runtime from Morpho's API (outside call allowed), then verify each with `asset()`. |

### Rates (verified live)

- **Aave**: `pool.getReserveData(USDC)` with this ABI (from library): `function getReserveData(address) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))`. Rate is **tuple field index [2]** (`currentLiquidityRate`), ray: `Number(rate)/1e27`. I read 31894321018487910121525150 → 3.19%.
- **Compound**: `comet.getUtilization()` → uint256 (18-dec fixed point, I read 680126343807917723), then `getSupplyRate(uint256)` → per-second rate, 18 dec (I read 776399935). APY = `Number(r)/1e18 * 31_536_000` → 2.45%. Two dependent reads; chain them.
- **Morpho**: GraphQL POST to `https://api.morpho.org/graphql`, body:
  ```
  query query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}
  ```
  variables `{c:[8453], a:[USDC], n:6}`. `netApy` is a fraction (0.0421 = 4.21%), may be null. Keep a vault only if `vault.asset()` == USDC address (read it, don't trust the API). Sort all rows by APY desc.

### Positions (units)

- Aave: `aUSDC.balanceOf(wallet)` → USDC, 6 dec (position grows each second).
- Compound: `comet.balanceOf(wallet)` → USDC, 6 dec.
- Morpho: `vault.balanceOf(wallet)` → **shares**; `vault.convertToAssets(shares)` → USDC 6 dec (the position).

### Functions read/sent (full signatures)

USDC: `function approve(address spender, uint256 value) returns (bool)` — value in 6-dec units.
Aave: `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)`, `function withdraw(address asset, uint256 amount, address to)` — 6 dec; referralCode 0.
Compound: `function supply(address asset, uint256 amount)`, `function withdraw(address asset, uint256 amount)` — 6 dec.
Morpho: `function asset() view returns (address)`, `function balanceOf(address) view returns (uint256)`, `function convertToAssets(uint256) view returns (uint256)`, `function deposit(uint256 assets, address receiver)`, `function withdraw(uint256 assets, address receiver, address owner)`, `function redeem(uint256 shares, address receiver, address owner)`.

### User actions (all simulated OK except Morpho, which needs a runtime address)

**Aave deposit**: `approve(pool, amt)` then `supply(USDC, amt, WALLET, 0)` — both simulated working (1 USDC deposited).
**Aave withdraw-all**: single `withdraw(USDC, 115792089237316195423570985008687907853269984665640564039457584007913129639935, WALLET)` — worked, position 0. (Max button fills the box with the position read just before; for the actual "withdraw all" send maxUint256.)
**Compound deposit/withdraw-all**: `approve(comet, amt)`, `supply(USDC, amt)`, `withdraw(USDC, maxUint256)` — all simulated working.
**Morpho deposit**: `approve(vault, amt)`, `vault.deposit(amt, WALLET)`.
**Morpho withdraw-all**: read `balanceOf(WALLET)` just before sending, then `redeem(shares, WALLET, WALLET)` in one batch. Partial withdraw: `withdraw(assets, WALLET, WALLET)`.

### Traps

- Amounts: parse user string → whole coins × 10^6 with string math (no parseFloat of amounts); disable buttons if invalid or amount > balance.
- Approve exact amount; re-approve each time (I saw allowance 0).
- Aave/Compound typed "withdraw all" leaves dust unless you pass `maxUint256` — always do.
- Morpho "withdraw that must leave nothing behind" = `redeem` of full share balance, not `withdraw` of assets.
- Rate reads can be null/undefined (Morpho netApy) — show "—".
- After tx lands: invalidate queries for balances/positions and show result; the position grows each second so re-read before max.
- `data-test` names: `wallet-balance`, `source` (rows, also `data-id` = `aave` / `compound` / vault address), `position`, `amount`, `deposit`, `withdraw`, `max`, `result`.
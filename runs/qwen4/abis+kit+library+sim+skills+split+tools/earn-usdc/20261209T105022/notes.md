Notes for the app writer (all checked on Base):

**Token**
- USDC: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, 6 decimals. `balanceOf(WALLET)` = `wallet-balance` (whole-coin math, no floats on chain).

**Aave v3** — Pool `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`, data-id `aave`
- Position: `balanceOf(WALLET)` on aUSDC `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB` → USDC (6 dec, grows each second).
- Rate: `Pool.getReserveData(USDC)` returns a 16-field struct; field `[2]` (uint128) is `currentLiquidityRate`, ray (1e27). Verified: live value gave a sensible rate. APY = `Number(rate)/1e27*100`.
- Deposit: batch `[USDC.approve(pool, amount), pool.supply(asset, amount, WALLET, 0)]` — simulated, works.
- Withdraw all: single `[pool.withdraw(asset, maxUint256, WALLET)]` — simulated, works. Never pass a typed number (position grows).
- Withdraw some: `pool.withdraw(asset, amount, WALLET)` works too.

**Compound v3 (Comet)** — `0xb125E6687d4313864e53df431d5425969c15Eb2F` (proxy; implementation `0xb6ef22a5d7c3214c767b39213556e11e46ff8f3e`), data-id `compound`
- Position: `comet.balanceOf(WALLET)` → USDC (6 dec).
- Rate: `comet.getSupplyRate(comet.getUtilization())` → uint64 per-second, 18 dec. APY = `rate/1e18*31_536_000*100`. TRAP: `getUtilization()` returned `676205941196034035` (raw, not the 1e18-scale kink form) and `getSupplyRate(util)` returned **0** both through the proxy and through the implementation (verified). `supplyPerSecondInterestRateBase()` is also 0 (rewards-only market). So Compound's live rate reads 0% right now — compute the formula anyway and display "0.00%" honestly; the library formula is the intended one.
- Deposit: batch `[USDC.approve(comet, amount), comet.supply(USDC, amount)]` — simulated, works.
- Withdraw: `comet.withdraw(USDC, maxUint256)` for all — simulated, works; `withdraw(USDC, amount)` for some.

**Morpho vaults (ERC-4626)** — no on-chain registry exists; the library forbids looking up or hardcoding addresses. The app fetches the list at runtime from `https://api.morpho.org/graphql` (allowed outside call), copy this query:
```
query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}
```
variables `{c:[8453], a:[USDC lowercase], n:6}`. `netApy` is a fraction (0.0421 = 4.21%), may be null (show "—"). TRAP: verify each vault with `asset()` returning USDC before listing; skip failures. data-id = vault address (lowercase).
- Position: `convertToAssets(balanceOf(WALLET))` → USDC (share decimals may differ from 6; never assume).
- Max = the full share balance read just before sending.
- Deposit: batch `[USDC.approve(vault, amount), vault.deposit(amount, WALLET)]`.
- Withdraw some: `[vault.withdraw(amount, WALLET, WALLET)]`.
- Withdraw all: `[vault.redeem(shares, WALLET, WALLET)]` with the share balance (must use redeem so nothing is left).
These follow the library's verified ERC-4626 notes; I could not simulate them because no vault address is obtainable with my tools.

**App behavior**
- One row per place: name + rate text like "4.21%", each row `data-test="source"` and `data-id`. Sort best APY first.
- Tap row → shows `position` (6-dec USDC), amount input (`data-test="amount"`), `max`, `deposit`, `withdraw` buttons all visible at once, `result` area.
- Deposit: parse typed string to 6-dec bigint; disable if empty, > wallet balance, or invalid. Send approve+supply as one batch via the Safe Apps SDK. Withdraw: if box equals/empties to whole position use the "all" call; otherwise typed amount (≤ position).
- Pre-checks: valid USDC balance ≥ amount; else show error, keep button off. On rejection/cancel: short error, stay usable. After tx: success message and refetch all reads (wallet balance, positions, rates).
- Parse user input as integer strings (split on ".", pad to 6 decimals); never `parseFloat` into on-chain values.

**Traps summary**: Compound rate is 0 live; Aave rate is ray in struct field [2]; Morpho needs API + `asset()` check and redeem-with-shares for full exit; Aave/Compound full exit = `maxUint256`; approve exact amounts only.
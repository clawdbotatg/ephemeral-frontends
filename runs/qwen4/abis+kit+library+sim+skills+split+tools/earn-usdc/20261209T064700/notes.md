All verified. Notes below.

```
# Research notes — "Best USDC interest on Base" app

## Addresses (all checked by tool/library)
- USDC (Base, 6 decimals): 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913
- Aave v3 Pool: 0xA238Dd80C259a72e81d7e4664a9801593F98d1c5
  - aUSDC (position token, balance in USDC 6 dec, grows): 0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB
- Compound v3 USDC market (Comet): 0xb125E6687d4313864e53df431d5425969c15Eb2F
  - balanceOf(wallet) IS the position, in USDC (6 dec)
- Morpho vaults: no address list contract. Fetch at runtime (only allowed outside call):
  POST https://api.morpho.org/graphql, query
  query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}
  variables { c:[8453], a:[USDC], n:6 }. netApy is a fraction (0.0421 = 4.21%), may be null (show "—" or skip).
  For each returned vault, read asset() on chain and keep only if it equals USDC.

## Rates (all read live)
- Aave: pool.getReserveData(USDC) with ABI returning ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128)); the rate is field index 2 (ray). APY fraction = Number(v)/1e27. (currently ~0.0324)
- Compound: comet.getSupplyRate(comet.getUtilization()) — both view, uint256. getUtilization() 18 dec (now 6.758e17); getSupplyRate is per-second 18 dec (now 1.125e11). APY = v/1e18 * 31_536_000 (~3.55% now).
- Morpho: netApy fraction straight from the API.
- Sort rows best-rate-first. Row text must contain "4.21%" style; data-id = "aave" | "compound" | vault address.

## Positions
- Aave: aUSDC.balanceOf(WALLET) → USDC 6 dec.
- Compound: comet.balanceOf(WALLET) → USDC 6 dec.
- Morpho: vault.balanceOf(WALLET) → shares; vault.convertToAssets(shares) → USDC 6 dec. Max button fills the box with this convertToAssets value.

## Transactions (simulate-verified, in order, one batch per action)
Aave deposit: 1) USDC.approve(0xA238…913 spender=pool, amount) 2) pool.supply(USDC, amount, WALLET, 0). Both worked.
Aave withdraw some: pool.withdraw(USDC, amount, WALLET). Worked.
Aave withdraw all: pool.withdraw(USDC, 2^256-1, WALLET). Worked; leaves aUSDC = 0 exactly.
Compound deposit: 1) USDC.approve(spender=comet, amount) 2) comet.supply(USDC, amount). Worked.
Compound withdraw some: comet.withdraw(USDC, amount). Worked.
Compound withdraw all: comet.withdraw(USDC, 2^256-1). Worked; leaves 0.
Morpho (library-verified ERC-4626; could not simulate — no verified address to test against, all vault addresses come from the API at runtime):
  deposit: 1) USDC.approve(spender=vault, amount) 2) vault.deposit(assets, WALLET)
  withdraw some: vault.withdraw(assets, WALLET, WALLET)
  withdraw all: vault.redeem(shares, WALLET, WALLET) with the FULL share balance read just before sending (typed numbers leave dust/shares behind).

## Traps found
- "max" must be the real 2^256-1 (115792089237316195423570985008687907853269984665640564039457584007913129639935). I tested 2^64-1 first and both pool withdraws reverted; the true max worked and zeroed the position.
- Approve exact amount in the same batch, immediately before supply/deposit — works; allowance is consumed in order. Approve failed in one test only because amount exceeded the remaining wallet balance (an app bug, not a contract trap).
- USDC amounts are 6 decimals everywhere (aUSDC, comet balance, vault convertToAssets). Parse typed strings like "1.5" with parseUnits(s, 6); never parseFloat.
- Morpho netApy can be null; API addresses must be filtered by asset()==USDC before listing.
- Aave referralCode is a uint16 → 0; onBehalfOf is the wallet address.
- Aave rate field must be read at struct index 2 (a big tuple; viem decodes by position).
```
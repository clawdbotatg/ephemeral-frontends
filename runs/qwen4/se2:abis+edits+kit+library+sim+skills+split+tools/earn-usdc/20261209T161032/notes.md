All verified. Notes:

```
## Addresses (Base 8453)
- USDC: 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 (6 decimals)
- Aave v3 Pool: 0xA238Dd80C259a72e81d7e4664a9801593F98d1c5
  - aUSDC (position token): 0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB (symbol aBasUSDC, 6 decimals; balanceOf = position)
- Compound v3 (Comet USDC market): 0xb125E6687d4313864e53df431d5425969c15Eb2F
  - comet.balanceOf(wallet) = position, in USDC base units (6 dec). Verified.
- Morpho USDC vaults: addresses come ONLY from the Morpho API at runtime (no on-chain registry, do not hardcode):

  const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`
  POST https://api.morpho.org/graphql, variables { c: [8453], a: [USDC], n: 6 }.
  netApy is a fraction (0.0421 = 4.21%), may be null. Before listing, read `asset()` on the vault and keep it only if it equals USDC.

## Reads
- Wallet USDC: USDC.balanceOf(wallet) → 6 dec.
- Aave rate: pool.getReserveData(USDC) returns a big struct; rate is field [2] (currentLiquidityRate), ray (27 dec). Checked now: 31950466297592071911959174 → 3.20%. apy = Number(rate)/1e27.
  Signature used: function getReserveData(address) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))
- Compound rate: comet.getSupplyRate(comet.getUtilization()), per-second, 18 dec. apy = Number(r)/1e18 * 31_536_000. Checked: utilization=680096849202806385 → rate 776366265 → ~2.45%.
  Signatures: function getUtilization() view returns (uint256); function getSupplyRate(uint256) view returns (uint256)
- Morpho rate: state.netApy from API (no on-chain rate read).
- Positions: Aave aToken.balanceOf(wallet) (6 dec); Comet.balanceOf(wallet) (6 dec, base); Morpho vault: balanceOf(wallet) → shares, then convertToAssets(shares) → USDC (6 dec).
  ERC-4626 sigs: function balanceOf(address) view returns (uint256); function convertToAssets(uint256) view returns (uint256); function asset() view returns (address)

## Transactions (simulated & working: approve 100 + supply 100 Aave, approve 50 + supply 50 Comet, wallet got aBasUSDC +99.999999 and cUSDC +49.999999)
Deposit (all three): two calls
1. USDC.approve(target, amountExact)
2. Aave:   pool.supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode) — asset=USDC, onBehalfOf=wallet, referralCode=0
   Comet:  comet.supply(address asset, uint256 amount)
   Vault:  vault.deposit(uint256 assets, address receiver)

Withdraw:
- Aave:   pool.withdraw(address asset, uint256 amount, address to) — for "everything" pass maxUint256.
- Comet:  comet.withdraw(address asset, uint256 amount) — maxUint256 for everything.
- Vault:  partial: vault.withdraw(uint256 assets, address receiver, address owner)
          everything: vault.redeem(uint256 shares, address receiver, address owner) with the FULL share balance read just before sending.

## Flows
- Max button: fill box with the position (not wallet balance): Aave/Comet = position read; vault = convertToAssets(balanceOf). When the box equals the whole position (or Max was used), withdraw must use maxUint256 (Aave/Comet) or redeem(all shares) (vault) so nothing is left behind; otherwise withdraw the typed amount.
- List sorted by rate desc, best first. Rows: name + "4.21%" rate.

## Traps
- Amounts are 6-dec USDC; parse typed decimal with string math (bigint), never parseFloat.
- Approve the exact typed amount each deposit (Safe may not batch approve+deposit automatically; send approve as its own tx first if writeContract batches don't work — but simulate shows two separate calls work).
- Vault netApy may be null: show "—" and sort nulls last.
- Morpho API is the one allowed external fetch; if it fails, still show Aave/Compound rows.
- Aave rate field is index [2] of the returned struct tuple.
- After a tx lands, refresh: wallet USDC, all positions, approvals.
```
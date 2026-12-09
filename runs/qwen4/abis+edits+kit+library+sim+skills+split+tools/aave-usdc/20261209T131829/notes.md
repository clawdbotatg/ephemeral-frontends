All verified. Notes for the app writer:

```
## Addresses (Base, chainId 8453)
- USDC: 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913  (6 decimals; symbol() = "USDC")
- Aave v3 Pool: 0xA238Dd80C259a72e81d7e4664a9801593F98d1c5 (proxy; functions above confirmed via abi)
- aUSDC ("aBasUSDC", the position): 0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB (symbol aBasUSDC), balanceOf in 6-decimal USDC

## Reads
- USDC.balanceOf(wallet) → uint256, 6 decimals (wallet USDC balance)
- aUSDC.balanceOf(wallet) → uint256, 6 decimals (Aave position, grows with interest)
- Optional APY: pool.getReserveData(USDC).currentLiquidityRate (field index 2, ray 1e27; Number(rate)/1e27 = fraction)

## Transactions (all confirmed working in simulate)
Deposit (one batch):
1. USDC.approve(address pool, uint256 amount)   // exact amount, 6-dec units
2. pool.supply(address asset = USDC, uint256 amount, address onBehalfOf = wallet, uint16 referralCode = 0)
   Solidity: function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)

Withdraw all (Max, one call):
- pool.withdraw(address asset = USDC, uint256 amount = maxUint256 (0xff…ff, 256 bits), address to = wallet)
  function withdraw(address asset, uint256 amount, address to) returns (uint256)
  Verified: leaves aUSDC balance exactly 0 ("nothing left behind").

Withdraw partial: same withdraw with the typed amount (6-dec units). Verified works (withdrew 1.499999 of a 1.499999 position).

## simulate results
- Batch approve(1500000) + supply(USDC, 1500000, WALLET, 0): works; wallet received +1.499999 aBasUSDC (aToken minted with slight index scaling — position can be a few units below deposited amount).
- withdraw(USDC, typed amount ≤ balance, WALLET): works, returns USDC to wallet.
- withdraw(USDC, maxUint256, WALLET): works, aUSDC balance = 0 afterwards.

## Traps
- The aUSDC symbol is "aBasUSDC" — read it if needed; it IS the USDC position.
- aToken balance can be slightly less than the typed deposit (index scaling) and grows each second; a typed partial withdraw of the full displayed balance could revert. For "withdraw everything", always use maxUint256, never a typed number.
- For partial withdraw, clamp: disable if amount > position.
- One simulate showed a withdraw failing right after a supply in the same second; it worked on retry/with a 5s wait. Not a code issue — if a tx reverts, show the error and let the user retry (rule 7).
- Approve must be exact amount (no unlimited) — and re-approve is needed whenever the previous allowance was consumed; simplest: always include the approve call in the deposit batch. Approve amount = the deposit amount exactly.
- Amounts: parse the typed string with parseUnits(str, 6) in viem (bigint only); validate max 2 decimal places, positive, ≤ wallet balance for deposit, ≤ position for partial withdraw.
- USDC on Base has no permit-free shortcut here; approve is required. No need to reset allowance to 0.
- Wallet address: use the Safe's address from the Safe Apps SDK for balanceOf/onBehalfOf/to; never window.ethereum.
```
All checks done. Notes for the implementer:

```
Notes: Aave v3 USDC earn on Base (chain 8453)

Addresses (all verified live)
- USDC: 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 (6 decimals, "USDC")
- Aave v3 Pool: 0xA238Dd80C259a72e81d7e4664a9801593F98d1c5
- aUSDC (aBasUSDC, the position): 0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB (6 decimals;
  confirmed as field [8] of pool.getReserveData(USDC) and by supplying: 1 USDC in -> balanceOf 1 unit-scale)

Functions the app reads (all view, wallet address = WALLET)
- USDC.balanceOf(WALLET) -> uint256, 6 decimals  ("wallet-balance")
- aUSDC.balanceOf(WALLET) -> uint256, 6 decimals, in USDC units ("position")
  (optional APY: pool.getReserveData(USDC).currentLiquidityRate, ray; Number(rate)/1e27)

Transactions (each action = ONE Safe batch; exact amount, never unlimited)

Deposit(amount A in 6-dec units):
  1. USDC.approve(0xA238...5c5? no: pool, A)
     function approve(address spender, uint256 value) returns (bool)
  2. pool.supply(USDC, A, WALLET, 0)
     function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)
     -> verified in simulate: approve + supply from a 100 USDC wallet worked; wallet -1 USDC,
        aUSDC balance +1 (in 6-dec units).

Withdraw(amount A):
  1. pool.withdraw(USDC, A, WALLET)
     function withdraw(address asset, uint256 amount, address to) returns (uint256)
     -> verified: supplying 1 USDC then withdrawing exactly the aUSDC balance (999999) worked;
        position went to 0, wallet USDC restored (+interest).
  TRAP: pool.withdraw(..., maxUint256, ...) FAILED on this chain with
  "NotEnoughAvailableUserBalance". Do NOT use maxUint for withdraw. For "Max"/withdraw-all,
  read aUSDC.balanceOf(WALLET) immediately before the batch and withdraw that exact amount —
  that leaves nothing behind (the position grows only by interest; read it right before sending).
  No approve needed for withdraw.

Validation before sending (show error, keep buttons enabled-safe)
- Amount must parse from string; never parseFloat for on-chain values. Parse "1.5" -> 1500000
  by splitting on "." and padding to 6 decimals (bigint math).
- Deposit disabled unless parsed amount > 0 and <= wallet USDC balance.
- Withdraw disabled unless parsed amount > 0 and <= position (aUSDC balance).
- Max button fills amount box with the position value formatted as whole coins (position / 1e6).

Other
- After a tx lands, refetch both balances (invalidate React Query / re-read) and show success in
  data-test="result". On wallet rejection/execution revert, show short error in the same element.
- Test names: wallet-balance, position, amount, deposit, withdraw, max, result.
  Number elements start with the number ("1.5", no "Balance:" prefix).
```
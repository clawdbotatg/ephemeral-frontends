All checks done. Notes for the app writer:

```
## Notes: Aave v3 USDC savings app (Base, chain id 8453)

### Contracts (all verified on chain)
- USDC: 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 — 6 decimals, symbol "USDC"
- Aave v3 Pool (proxy, use this address): 0xA238Dd80C259a72e81d7e4664a9801593F98d1c5
- aBasUSDC (aToken = the user's position): 0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB
  (6 decimals; balanceOf(wallet) is the position, grows with interest)

### Reads (wagmi useReadQuery / readContract)
- USDC.balanceOf(address) -> uint256, 6 decimals — wallet's spendable USDC
- aBasUSDC.balanceOf(address) -> uint256, 6 decimals — deposited position
- pool.getReserveData(USDC) -> struct; currentLiquidityRate is field index 2
  (uint128, ray = 1e27). APY% = Number(rate) / 1e27 * 100. Live value now: 32582254225731839683547640 → ~3.26%.
- pool.getReserveAToken(USDC) -> address (to confirm aToken address instead of hardcoding, optional)

### Writes (all simulated OK, in order)
Deposit (two wallet requests; approve then supply):
1. USDC.approve(pool, amountRaw)   amountRaw = parseUnits typed string * 10^6 (bigint, exact — no floats)
2. pool.supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)
   args: (USDC, amountRaw, WALLET, 0). No return value.
Simulate result: approve works, supply works; wallet ended -1000 USDC, +999.999999 aBasUSDC.

Withdraw all (one request):
- pool.withdraw(address asset, uint256 amount, address to) returns (uint256)
  args: (USDC, maxUint256, WALLET). maxUint256 = 115792089237316195423570985008687907853269984665640564039457584007913129639935n (viem maxUint256).
  NOTE: passing maxUint256 is accepted even though the ABI is uint256 — the contract treats it as "all".
  Simulated: works, leaves 0 aTokens, returns the 1 dust wei-ish (999999999 after 1000 supplied — tiny rounding).
Partial withdraw works the same with amountRaw <= aToken balance.

### UI
- Show: wallet USDC balance (data-test="wallet-usdc"), deposited position (data-test="position"),
  APY percent (data-test="apy"), amount input (data-test="amount"), Max button (data-test="max"),
  Deposit button (data-test="deposit"), Withdraw button (data-test="withdraw"),
  one result element (data-test="result"), address (data-test="wallet").
- Max sets amount = aBasUSDC balance formatted to 6 decimals (position, not USDC balance).
- Deposit disabled unless: valid number, > 0, <= USDC balance, chain id 8453.
- Withdraw disabled unless position > 0 (partial amount optional; cap at position).
- Approve exact typed amount each time (never unlimited); if approve already >= amount, could skip — but simple: always approve exact amount first.
- After tx: refetch balances + APY, show success in result. On revert/reject: short error, stay usable.

### Traps found
- USDC has 6 decimals — format/parse with 10^6, never 18.
- The tool's maxUint256 constant differs from the "true" 2^256-1; viem's maxUint256 value works on chain.
- aToken symbol is "aBasUSDC", 6 decimals, value = position.
- getReserveData rate is a tuple field [2]; parse defensively by position in the returned struct array.
- Supply rounds the user's raw amount down to shares; balance may land a few units under the typed amount — normal.
- referralCode is uint16 = 0 (a number, not bigint). onBehalfOf = the wallet address from useAccount().
```
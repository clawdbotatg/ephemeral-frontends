Base (8453):
- USDC: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (6 decimals).
- Aave v3 Pool: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`.
- aUSDC (what the wallet holds while deposited; its `balanceOf` is the position, in USDC, growing each second):
  `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB`.
- Deposit: `USDC.approve(pool, amount)` then `pool.supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)`.
- Withdraw: `pool.withdraw(address asset, uint256 amount, address to)`. To take everything, pass
  `type(uint256).max` (viem: `maxUint256`) as the amount. A typed number leaves dust, because the position grows.

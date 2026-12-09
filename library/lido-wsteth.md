# Lido (stake ETH, get wstETH or stETH)
Also: lido, stake, staking, liquid, wsteth, steth, eth2, validator, rewards

Ethereum (1).
- wstETH: `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0` (18 decimals).
- Stake: send ETH straight to the wstETH contract (a plain transfer, `data: "0x"`). It stakes with Lido and mints
  wstETH to the sender in the same call.
- `wstETH.stEthPerToken() → uint256`: ETH per 1 wstETH, 18 decimals. `wstETH.getWstETHByStETH(uint256 eth) → uint256`:
  what an amount of ETH gives.
- Calling Lido's own `submit` gives stETH (a balance that grows), not wstETH. For wstETH use the plain transfer above.

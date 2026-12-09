# Token addresses (USDC, WETH, wstETH)
Also: token, tokens, coin, coins, usdc, weth, wsteth, address, addresses, decimals, stablecoin, dollar

Base (8453):
- USDC: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (6 decimals)
- WETH: `0x4200000000000000000000000000000000000006` (18 decimals)

Ethereum (1):
- USDC: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` (6 decimals)
- WETH: `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` (18 decimals)
- wstETH: `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0` (18 decimals)

An address from one network is a different thing, or nothing, on another. Always read `symbol()` and `decimals()`
from an address before using it.

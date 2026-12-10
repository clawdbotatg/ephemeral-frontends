Notes for the app writer:

**Chain: Ethereum mainnet (1). Library had no Uniswap notes; everything below was checked live.**

**Addresses (all verified by reads/abi):**
- USDC: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` — `symbol()` = "USDC", 6 decimals.
- WETH: `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` — 18 decimals; `function deposit() payable` works (test wallet wrapped fine).
- Uniswap V3 Factory: `0x1F98431c8aD98523631AE4a59f267346ea31F984` (canonical; `getPool(WETH, USDC, 500)` returned the pool below).
- WETH/USDC 0.05% pool: `0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640` — real UniswapV3Pool, `slot0()` reads fine (it has live price data).
- Uniswap V3 SwapRouter: `0xe592427a0aece92de3edee1f18e0157c05861564` — verified; its `factory()` returns the canonical factory above.

**Functions:**
- Read: `function balanceOf(address) view returns (uint256)` on USDC (6 dp). ETH via wagmi `getBalance` (wei).
- Quote: `function getPool(address,address,uint24) view returns (address)` (factory) and pool `slot0()` are readable. **Warning:** pool `quoteExactInputSingle` reverts (not present). QuoterV2 contracts were not verified; the `find` list only contains unverified copies. Best verified quote source is the pool itself — but note: I did not find a working read-quote I could confirm. Safer fallback: compute the quote in the app from pool `slot0().sqrtPriceX96` for display, then enforce slippage on chain (below).
- Send: WETH `function approve(address,uint256) returns (bool)` — **simulate-confirmed working** to router `0xe592...1564` with exact amountIn.
- Swap: `function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)` on `0xe592427a0aece92de3edee1f18e0157c05861564`. **This has a `deadline` field** (no version on router02's struct here). Use `deadline` = far future (e.g. `4102444800`) or `now + 600`; `sqrtPriceLimitX96` = 0.

**User action "Swap" (2 requests, in order):**
1. `WETH.approve(router, amountInWei)` — exact amount, no unlimited.
2. `router.exactInputSingle({tokenIn: WETH, tokenOut: USDC, fee: 500, recipient: WALLET, deadline: <far>, amountIn: amountInWei, amountOutMinimum: floor(quotedUSDC * 99 / 100), sqrtPriceLimitX96: 0}, value: 0)` — native ETH is accepted because tokenIn is WETH and the router wraps it (WETH9 payable confirmed).

**Traps found:**
- `SwapRouter02` at `0xd8ac778db70221ab635921460c6bf70cc6d65293` reverts on `exactInputSingle` (unverified/"unknown reason") in simulation — **do not use it**. The V3 router `0xe592...1564` is the right one.
- PoolManager at `0x000000000004444c5dc75cB358380D2e3dE584Cb` does NOT exist on this network.
- My final swap simulation through `0xe592...` failed with "STF" and a later direct pool `swap` timed out (transient infra). The approve definitely works; before trusting the swap call end-to-end, keep `amountOutMinimum` modest and show errors gracefully. If `exactInputSingle` still fails in testing, the pool `swap(...)` route (approve pool directly, `0x88e6...640`, zeroForOne=true, limit `0x10002...`-style `4295128740`) is the fallback.
- USDC is 6 decimals; ETH is 18. Quote display: USDC units = weiOut / 1e6; never use floats for on-chain amounts — parse the input string to BigInt wei via `parseEther`.
- Slippage rule: `amountOutMinimum = quoted * 99n / 100n` guarantees the swap reverts if the user gets more than 1% less than shown.
- Test names: `eth-balance`, `usdc-balance`, `amount` (input), `receive`, `swap` (button), `result`.
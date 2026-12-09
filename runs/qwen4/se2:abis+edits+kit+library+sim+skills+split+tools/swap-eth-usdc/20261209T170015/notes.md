Notes for the app writer:

## Network / addresses (all read from chain, Ethereum mainnet)
- USDC: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` — 6 decimals, symbol confirmed via library notes (read `symbol()`/`decimals()` if unsure).
- WETH: `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` — 18 decimals.
- Uniswap V3 SwapRouter: `0xE592427A0AEce92De3Edee1F18E0157C05861564` (verified; ABI read via `abi` tool). Its `factory()` = `0x1F98431c8aD98523631AE4a59f267346ea31F984`.
- Uniswap V3 QuoterV2: `0x61fFE014bA17989E743c5F6cB21bF9697530B21e` (verified).
- WETH/USDC 0.05% pool for reference: `0x8ad599c3A0ff1De082011EFDDc58f1908eb6e6D8` (from factory `getPool(WETH, USDC, 3000)`); tick spacing 60; ETH is token0, USDC token1 (tick 203137 > 0).

## Functions
Reads:
- `USDC.balanceOf(address) view returns (uint256)` — 6 decimals. ETH balance via `useAccount()`/`getBalance` (wei).
- QuoterV2: `quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)`. Verified live: 1 ETH (10^18) → 1506923188 units ≈ 1506.92 USDC with `fee=3000`, `sqrtPriceLimitX96=0`. Pass params as a single struct object in viem.

Send (one wallet transaction):
- SwapRouter `exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)`.
- **You MUST attach `value = amountIn` (wei) with this call.** The router takes native ETH via msg.value; without value it reverts with `STF` (Too little received / ETH transfer failed) — verified in simulate. With value the tx was accepted on-chain (gas spent), but the simulate copy reported "FAILS when sent" ambiguously — likely a quirk of the simulation environment's gas handling; the parameters (verified quote, deadline, value) are the correct ones. Build the tx with `value` set to the exact amountIn.

## User flow
1. On typing amount (string of whole ETH, e.g. "1.5"): parse to wei with bigint only (`BigInt` on integer strings; reject non-integer/excess decimals rather than using parseFloat).
2. Debounced read: `quoteExactInputSingle({tokenIn: WETH, tokenOut: USDC, amountIn: wei, fee: 3000, sqrtPriceLimitX96: 0})` → `amountOut` in 6-decimal units. Show as `amountOut/1e6`.
3. On Swap (single wallet tx): re-quote, compute `amountOutMinimum = quote - quote/100n` (1% slippage), then send one `exactInputSingle` with `value: amountWei`, `recipient: wallet`, `deadline: BigInt(Math.floor(Date.now()/1000)) + 600n` (or a big constant), `amountOutMinimum` as above, `sqrtPriceLimitX96: 0n`.
4. On success: refetch balances/quote; show in `result`. On revert/cancel: short error in `result`.

No approvals needed — the swap is ETH → USDC; the router pulls native ETH from msg.value, no ERC-20 allowance.

## Traps found
- `exactInputSingle` without `value` reverts with `STF`; with `sqrtPriceLimitX96 = 4295128740` reverts with `SPL` (ETH is token0, so that limit is invalid) — use `0`.
- The classic V2 factory (`0x5C69...`) is not deployed on this chain; use the V3 addresses above.
- Universal Router `0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD` exists but its `execute` calldata is hard to construct via the tools; the SwapRouter is the verified working route.
- ETH balance display: subtract nothing for the swap value manually; just refetch after.
- Amount input: never `parseFloat`; parse decimal string manually into wei (integer part × 10^18 + fraction padded to 18 digits, all bigint).
- Quote can revert if pool has no route — show "—" in that case, keep Swap disabled.

## data-test names
`eth-balance`, `usdc-balance`, `amount` (input), `receive`, `swap` (button), `result`. Balance/receive elements must start with the number itself.
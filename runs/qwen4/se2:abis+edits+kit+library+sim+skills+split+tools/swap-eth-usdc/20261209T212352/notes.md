All checked on chain. Notes for the app writer:

## Notes: ETH → USDC swap via Uniswap v3 (Ethereum mainnet)

### Addresses (all verified on chain)
- **SwapRouter02**: `0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45` — name reads `SwapRouter02`; has `exactInputSingle` (single-hop, native ETH in).
- **QuoterV2**: `0x61fFE014bA17989E743c5F6cB21bF9697530B21e` — name reads `QuoterV2`.
- **WETH**: `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` (18 dec) — used only as `tokenIn` in the path/quote, never deposited.
- **USDC**: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` — read on chain: `symbol()="USDC"`, `decimals()=6`.
- Pool WETH/USDC 0.05% exists: `0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640` (read from Uniswap V3 Factory `0x1F98431c8aD98523631AE4a59f267346ea31F984`, `getPool`).

### Reads
- Balances: wallet ETH = `getBalance` (18 dec); USDC = `balanceOf(address) → uint256` (6 dec).
- Quote, live per keystroke (debounced):
  `function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)`
  on QuoterV2, with params `{tokenIn: WETH, tokenOut: USDC, amountIn: <wei, bigint>, fee: 500, sqrtPriceLimitX96: 0}`. `amountOut` is in 6-decimals USDC (checked: 1 ETH → `1506706513` ≈ 1506.7 USDC). It is a non-view call in the ABI but works as a `read`/eth_call (viem `simulateContract` or `readContract` both fine — I read it with the read tool successfully).

### Transaction (simulated, works)
One call, no approval needed (ETH is native — the router pulls `msg.value`):
- To SwapRouter02:
  `function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)`
  - value = amountIn (wei of ETH typed)
  - params: `{tokenIn: WETH, tokenOut: USDC, fee: 500, recipient: <wallet address>, amountIn: <wei>, amountOutMinimum: <see below>, sqrtPriceLimitX96: 0}`
- Simulated 0.001 ETH: worked, wallet got **+1.506745 USDC**, −0.001 ETH, no other balance change.
- **amountOutMinimum = quote × 99n / 100n** (BigInt from the fresh quote) → fails rather than deliver >1% worse than shown. I accidentally sent a 1 ETH-scale minimum with 0.001 ETH and it reverted "Too little received" — proof the min is enforced; use the quote for the exact amount being swapped, computed right before sending.

### Flow
1. Type in `amount` (whole-coin string like "1.5"). Convert to wei with pure string/BigInt math (split on ".", pad fraction to 18 digits) — never parseFloat for chain values.
2. If wei > 0, fetch quote → show `receive` as `(amountOut / 1e6)` with up to 6 decimals (integer division + remainder for display, or format from the bigint).
3. Swap button disabled unless: valid positive amount, quote succeeded, wallet ETH balance ≥ amountIn (+ gas headroom). One wallet request sends the single `exactInputSingle`.
4. On success show "Swapped … got … USDC" in `result` and refetch both balances. On revert/cancel show short error, keep page usable.

### Traps
- The quoter returns a 4-tuple; only the first value is needed.
- Recompute the quote (or reuse a quote < a few seconds old) so `amountOutMinimum` matches the amountIn actually sent; stale quote + min = revert.
- USDC has 6 decimals, ETH 18 — don't mix when comparing/formatting.
- `recipient` must be the Safe's own address from `useAccount()`.
- No ERC-20 approve call exists in this flow — don't add one; USDC is only received.
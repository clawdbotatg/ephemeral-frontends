## Notes for the app writer

**Goal:** Swap ETH → USDC on Ethereum (chain id 1), Uniswap v3. Simulated swap verified working.

### Addresses (all verified on chain)
- **WETH**: `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` (symbol `WETH`, 18 decimals). ETH itself is swapped as msg.value — no wrap/unwrap needed.
- **USDC**: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` (6 decimals, `decimals()` read = 6).
- **SwapRouter02**: `0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45` (verified via `abi`; has `exactInputSingle`, `exactInput`).
- **QuoterV2**: `0x61fFE014bA17989E743c5F6cB21bF9697530B21e` (verified via `abi`; `quoteExactInputSingle`).
- **Pool fee tier**: **500** (0.05%). Checked quote for 0.01 ETH: fee 500 → 14,740,082 units vs fee 3000 → 14,719,767; 500 is better. Both pools exist and give ~1474 USDC per ETH.

### Functions

Reads (via wagmi):
- WETH `balanceOf(address) → uint256` (18 dec) — but for plain ETH use wagmi's `getBalance()`; ETH balance and WETH balance are different. Use `useBalance`/native balance for `eth-balance`.
- USDC `balanceOf(address) → uint256` (6 dec) → `usdc-balance`.
- QuoterV2 `function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)` — params `{tokenIn: WETH, tokenOut: USDC, amountIn: wei, fee: 500n, sqrtPriceLimitX96: 0n}`. Returns USDC in 6-dec units. Verified: 0.01 ETH → `14740082`.
  - This is a **non-view** function in the ABI; use `readContract` (eth_call) or `simulateContract` — it's the standard QuoterV2 pattern and works as a plain call.

Send (verified in simulate, wallet ended with +14.740082 USDC, −0.01 ETH):
- SwapRouter02 `function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)`
  - params: `{tokenIn: WETH, tokenOut: USDC, fee: 500n, recipient: wallet, amountIn: weiAmount, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n}`, `value: weiAmount`. **No ERC-20 approve needed** — ETH goes as msg.value. One transaction per swap.

### User flow
1. Type ETH amount (string, parse with `parseUnits(amount, 18)` — never floats). Validate: positive, ≤ ETH balance (leave nothing extra, user swaps typed amount).
2. Debounced quote via `quoteExactInputSingle` → `receive` (USDC, format 6 dec).
3. On Swap: `amountOutMinimum = quote * 9900n / 10000n` (1% max slippage — transaction reverts below the shown amount). Set `value = amountIn`. Recency: use a fresh quote right at click if practical; the on-chain min already guarantees ≤1% loss vs the last shown quote.
4. After receipt: show success in `result`, refetch balances (invalidate queries). On revert/cancel: show error in `result`, keep page usable.

### Traps
- **18 vs 6 decimals**: amountIn wei, quote/minOut in 6-dec USDC units. `amountOutMinimum` is USDC units, not wei.
- ETH balance ≠ WETH balanceOf; wallet holds native ETH, quote tokenIn is WETH but router takes native ETH with `value`.
- Fee tier must be 500n consistently for both quote and swap (path mismatch = wrong pool).
- Test wallet has 10 ETH; test names: `eth-balance`, `usdc-balance`, `amount`, `receive`, `swap`, `result`. Number elements must hold the number first.
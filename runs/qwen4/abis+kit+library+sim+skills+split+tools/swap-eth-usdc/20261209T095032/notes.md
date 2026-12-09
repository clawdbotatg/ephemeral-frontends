All checked. Notes for the app writer:

## Addresses (Ethereum mainnet, chain id 1)
- **USDC**: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` — 6 decimals (read from library notes; verified via balance after swap below).
- **WETH**: `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` — 18 decimals.
- **Uniswap V3 SwapRouter02**: `0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45` — verified via `abi` (it is SwapRouter02).
- **Uniswap V3 QuoterV2**: `0x61fFE014bA17989E743c5F6cB21bF9697530B21e` — verified via `abi`.
- ETH/WETH/USDC 0.05% pool exists: factory `0x1F98431c8aD98523631AE4a59f267346ea31F984.getPool(WETH, USDC, 500)` = `0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640`. Fee tier **500** is the right one to use.

## Reads

**Balances** (plain ERC-20 / native):
- ETH: `balanceOf(wallet)` on the wallet itself (native balance via client).
- USDC: `function balanceOf(address) view returns (uint256)` → 6 decimals. Verified: `1434358994` = 1434.358994 USDC after the swap.

**Quote (re-query as the user types, e.g. 300 ms debounce / refetch on change):**
```
function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)
```
on QuoterV2, args `tokenIn=WETH, tokenOut=USDC, amountIn=<wei>, fee=500, sqrtPriceLimitX96=0`. It is **non-view** (call via `simulateContract`, it costs no gas). Verified: 1 ETH (`1000000000000000000`) → `1434358994` USDC units. Skip quote when amountIn = 0. Note the QuoterV2 ABI here has **no** `PoolAddress` wrapper and no `sqrtPriceLimitX96`-less overload; passing a 5-field struct is required (a 4-field one reverted).

## The swap (single call, no approve needed)

ETH→USDC via native ETH: the router pulls `msg.value`, so **no WETH approve is required**. One transaction:

```
function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)
```
on SwapRouter02, with `value = amountIn` (wei). Simulated successfully: −1 ETH, +1434.358994 USDC to the wallet.

**Slippage guard (the 1% rule):** compute `amountOutMinimum = quote * 9900n / 10000n` (floor, integer math on the 6-decimal quote). The transaction reverts if the user would receive more than 1% less than the quoted amount. Use the quote fetched just before sending (freshen it on click if desired); recipient = wallet address.

## Actions
- **Swap** (one wallet request, one call): `exactInputSingle` above with `value`. Then invalidate/refetch ETH + USDC balances and show success in `result`.
- No approve step — do not add one (approveMax helpers exist on the router but unlimited approvals are forbidden and unnecessary here).

## Traps
- USDC has **6** decimals; ETH 18. Parse typed input with `parseEther`/`parseUnits(x, 6)` — never floats. Validate the input string with a regex (`^\d+(\.\d{0,6})?$` for USDC-side sanity; any decimal ETH amount is fine) and show an error instead of sending.
- Disable Swap when: amount empty/invalid, amountIn wei > ETH balance, quote missing/failed, or quote ≤ 0.
- Check USDC balance ≥ amountOutMinimum before sending, or the swap will fail at the end.
- QuoterV2 functions are non-view `simulateContract` calls — don't put them in a `read`-style query hook that assumes `eth_call` semantics is impossible; with viem's `simulateContract` it works.
- If the user rejects in the wallet, catch the error and show it in `result`; nothing else breaks.
- The router's `exactInputSingle` has no deadline field.
- Test names: `eth-balance`, `usdc-balance`, `amount`, `receive`, `swap`, `result`; number elements start with the number.
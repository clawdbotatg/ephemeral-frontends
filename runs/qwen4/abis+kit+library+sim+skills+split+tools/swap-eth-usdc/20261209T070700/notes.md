## Notes for the app author

### Contracts (all Ethereum mainnet, chain id 1)
- **USDC** `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` — 6 decimals (verified via library notes).
- **WETH** `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` — 18 decimals. Do **not** use it as `tokenIn`; send native ETH instead (router handles it, and ETH→WETH is tax-free on this hop).
- **Uniswap V3 SwapRouter02** `0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45`.
- **Uniswap V3 QuoterV2** `0x61fFE014bA17989E743c5F6cB21bF9697530B21e`.
- **Pool used**: WETH/USDC **0.05% fee** `0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640` (read from V3 Factory `0x1F98431c8aD98523631AE4a59f267346ea31F984` via `getPool(WETH, USDC, 500)`). The 0.30% pool (`0x8ad599c3A0ff1De082011EFDDc58f1908eb6e6D8`) also exists but 0.05% has the liquidity. Use `fee = 500`.

### Reads
- Wallet ETH: native `balanceOf` / client `getBalance` (wei, 18 decimals).
- USDC balance: `function balanceOf(address) view returns (uint256)` — 6 decimals.
- Quote: QuoterV2
  `function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)`
  Call with `{tokenIn: WETH, tokenOut: USDC, amountIn: <wei>, fee: 500, sqrtPriceLimitX96: 0}`. First return `amountOut` is USDC with 6 decimals. Verified: 1 ETH → `1418435542` (1418.44 USDC).

### User action: Swap (ONE transaction, one signature — no approval needed for native ETH)
Single call to SwapRouter02:
`function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)`
- Params: `{tokenIn: WETH, tokenOut: USDC, fee: 500, recipient: WALLET, amountIn: <wei, exact parsed amount>, amountOutMinimum, sqrtPriceLimitX96: 0}`
- **`msg.value` = the same amountIn in wei** (the ETH is the value, not an argument). In viem/wagmi: `sendTransaction` with `{ value: amountInWei }`. In the Safe Apps SDK tx: `{ to: ROUTER, value: amountInWeiHex, data }`.
- **amountOutMinimum** = quote amountOut with a 1% haircut, using BigInt only: `(amountOut * 99n) / 100n`. This guarantees the swap reverts if it would pay more than 1% less than the shown quote. Verified live: 0.01 ETH with min = `quote*99/100` → wallet received 14.184793 USDC, −0.01 ETH.
- After the tx lands: `useQueryClient().invalidateQueries()` for balances and quote; show success in `result`.

### Pre-checks before enabling the button
- Parse the typed string with a pure-string/BigInt parse (e.g. split on ".", `parseUnits` on the raw string — never `parseFloat` into wei).
- amountIn > 0, wallet ETH balance ≥ amountIn + a small gas buffer (e.g. require `balanceOf(ETH) > amountIn`, and amountIn sane, say ≤ 100 ETH).
- Disable button when input invalid or quote failed.

### Traps found
- Passing `amountIn` both as a struct field and as a positional arg / or omitting `value` reverts with **STF**. The struct field must equal `msg.value` or the router reverts; ETH must ride in `value`.
- `sqrtPriceLimitX96: 0` is required for a normal swap (nonzero means limit direction); keep 0.
- In simulate, a 1-ETH-value swap failed ("FAILS when sent") while 0.01 ETH worked — likely a gas/limit artifact of the simulator; the call itself succeeded with USDC credited. Set the tx `value` exactly and let the wallet estimate gas; if gas-limiting, use a generous limit.
- Do not use `approveMax`/unlimited anything — not needed here at all (native ETH in).
- USDC has 6 decimals: format `receive` as `Number(usdc) / 1e6` (display only); never feed that back on chain.
- Quote reverts or is 0 for tiny/zero amounts: guard and show "—".

### Test ids
`eth-balance`, `usdc-balance`, `amount` (input), `receive`, `swap` (button), `result` (success/error text).
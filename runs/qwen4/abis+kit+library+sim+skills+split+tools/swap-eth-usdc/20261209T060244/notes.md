## Notes: ETH → USDC swap on Uniswap (Ethereum mainnet)

### Contracts (all read/checked on chain)
| Address | What |
|---|---|
| `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` | USDC — **6 decimals**, `balanceOf` returns 6-dec units. Confirmed via `decimals()`. |
| `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` | WETH — 18 decimals. Confirmed from the Uniswap V2 Router's `WETH()`. |
| `0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D` | Uniswap V2 Router02. `factory()` → `0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f`, `WETH()` confirmed. |
| `0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f` | V2 Factory. `getPair(WETH, USDC)` → `0xB4e16d0168e52d35CaCD2c6185b44281Ec28C9Dc` (pair exists, has liquidity). |

### Reads
- **ETH balance:** wallet's native balance via the wallet's client (`getBalance({ address })`, wei, 18 decimals). USDC has no wrapper; the Safe holds plain ETH.
- `USDC.balanceOf(address) → uint256` — **6 decimals**.
- **Quote:** `Router.getAmountsOut(uint256 amountIn, address[] path) view returns (uint[] amounts)` — verified: 1 ETH in → `["1000000000000000000","1414719804"]`, i.e. 1414.719804 USDC (6 dec). Path `[WETH, USDC]`. Re-quote as the user types (debounced).

### User action: Swap (ONE batch, verified in simulate)
Send as a single Safe batch of 3 transactions to the wallet address:

1. `function deposit() payable` on **WETH** `0xC02aaA…56Cc2`, value = exact `amountIn` wei. (Verified works.)
2. `function approve(address spender, uint256 value) returns (bool)` on **WETH**, `spender = 0x7a250d…488D` (router), `value = amountIn` wei — **exact amount, never unlimited**. (Verified works.)
3. `function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint[] amounts)` on the router:
   - `amountIn` = same wei amount,
   - `amountOutMin` = USDC 6-dec units, floor of `quote * 99 / 100` (slippage guard: fails rather than giving >1% less than shown),
   - `path = [WETH, USDC]`,
   - `to` = wallet address,
   - `deadline` = e.g. current block timestamp + 1200 s (any future timestamp worked in simulate).

Simulate result of the full batch: −1 ETH, +1414.719804 USDC, `balanceOf(WALLET) = 1414719804`. Exactly the quoted amount. ✔

### Pre-flight checks (disable button / show error)
- Amount parses to a valid positive number with ≤18 decimals; convert with `parseEther`-style string math only (no floats on chain: `bigint(Math.round(parseFloat(s) * 1e18))` is OK for display-quote, but prefer `parseUnits(s, 18)` with try/catch).
- `amountIn <=` wallet ETH balance minus an ETH gas buffer; else show an error.
- USDC balance read: `balanceOf`.

### Traps found
- **`swapExactTokensForETH` does NOT work** here: with path `[WETH, USDC]` it reverts `UniswapV2Router: INVALID_PATH`. Use `swapExactTokensForTokens` (it just leaves USDC in the wallet).
- The router pulls WETH via `transferFrom` — the app **must** call WETH `approve` for the exact `amountIn` in the same batch, or it reverts `TRANSFER_FROM_FAILED`.
- Native ETH is not accepted by the router; it must be wrapped with WETH `deposit()` first.
- USDC is 6 decimals; ETH 18. Never mix: convert display strings with `formatUnits`/`parseUnits`.
- After the tx lands, invalidate/refetch all queries (balances + quote).

### UI/test names
`eth-balance`, `usdc-balance`, `amount` (input), `receive` (quoted USDC, e.g. "1414.719804 USDC" — number first), `swap` (button), `result` (success or short error). One `sendTransactions` (Safe Apps SDK batch) covers the whole swap.
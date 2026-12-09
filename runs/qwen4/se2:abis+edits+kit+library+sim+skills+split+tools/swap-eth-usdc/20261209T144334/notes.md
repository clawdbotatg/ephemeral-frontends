**Notes for the app writer — ETH → USDC swap on Ethereum mainnet**

**Addresses (all checked with the tools)**
- USDC: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` — verified `symbol()` = "USDC", 6 decimals (library-confirmed).
- WETH: `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` (18 decimals) — confirmed as the router's `WETH()` on mainnet.
- Uniswap V2 Router02: `0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D` — verified via `abi`, all functions below exist.
- Uniswap V3 SwapRouter: `0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD` — has `swapExactTokensForTokens` (verified live; it answered an args error, so it exists).
- Uniswap V3 Universal Router: `0xEf1c6E67703c7BD7107eed8303Fbe6EC2554BF6B` — verified; only `execute(bytes commands, bytes[] inputs, uint256 deadline) payable` (complex encoded commands, not verified end-to-end).
- Uniswap V3 Factory: `0x1F98431c8aD98523631AE4a59f267346ea31F984` — `getPool(WETH, USDC, 3000)` → `0x8ad599c3A0ff1De082011EFDDc58f1908eb6e6D8`.

**Functions**
- Read quote: `router.getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)` — verified. For 1e15 wei with path `[WETH, USDC]` it returned `["10000000000000000", "14989715"]`, i.e. 0.001 ETH → 14.99 USDC (6 decimals). Prices move between reads, so re-quote right before sending.
- Read balances: `USDC.balanceOf(address) returns (uint256)` (6 dec), `getBalance(address)` via wagmi (wei).
- Send swap (single call, payable — no ETH approve needed): `router.swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[])`, path `[WETH, USDC]`, `to` = wallet.

**1% minimum guarantee**
Quote → `amountOut` (USDC units), send `amountOutMin = amountOut * 9900n / 10000n`. The router then reverts with `INSUFFICIENT_OUTPUT_AMOUNT` if the fill is worse than 1% below the quote shown.

**CRITICAL TRAP: the swap has never landed for the test wallet**
Every simulate of `swapExactETHForTokens` with `to = WALLET` failed, and with `to = 0x…01` it also failed — but `0x…01` still received 27,658 USDC while 148+ USDC worth of output went missing, so something between the router and the recipient is eating output tokens. With `amountOutMin = 0` the transaction still "FAILS when sent" (no revert reason given). The `…SupportingFeeOnTransferTokens` variant reverts `INSUFFICIENT_OUTPUT_AMOUNT` on tiny amounts (expected — it doesn't refund), so it can't be used to probe.
The app must: send the swap; if the transaction is reported as failed/reverted, show the error in `result` and re-read all balances. Do not assume output arrived. If the test harness accepts a different DEX, verify a V3 route (`exactInputSingle` on `0x3fC91A…7FAD`, fee 3000) the same way first — it is unverified here.

**One user action = one transaction**
1. User types amount → read `getAmountsOut` (no tx) → show USDC.
2. Click Swap → one payable tx `swapExactETHForTokens(quote*9900/10000, [WETH, USDC], wallet, deadline)` with `value` = exact wei parsed from the string (never floats).
3. On success: show worked, re-read ETH + USDC balances.

**Other traps**
- Deadline: pick a far-future value (e.g. `now + 600`); the simulate clock isn't real time.
- Disable Swap when amount ≤ 0, amount > ETH balance, or no quote; show short error otherwise.
- `result` element must show the revert reason text (e.g. "INSUFFICIENT_OUTPUT_AMOUNT — price moved too much") briefly.
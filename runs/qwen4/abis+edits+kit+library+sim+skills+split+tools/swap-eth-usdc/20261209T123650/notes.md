## Notes for the app writer

### Addresses (Ethereum mainnet, chainId 1)
- **WETH**: `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` (18 decimals) — verified via library.
- **USDC**: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` (6 decimals) — verified: `symbol()` → "USDC".
- **SwapRouter (Uniswap v3 SwapRouter, not UniversalRouter)**: `0xE592427A0AEce92De3Edee1F18E0157C05861564` — verified via `abi` + `factory()` → `0x1F98431c8aD98523631AE4a59f267346ea31F984`.
- **QuoterV2**: `0x61fFE014bA17989E743c5F6cB21bF9697530B21e` — verified via `abi`.

### Functions
Reads (no approval needed; ETH is native, sent as `value`):
- `WETH.balanceOf(address) → uint256` (18 dec), `USDC.balanceOf(address) → uint256` (6 dec), `client.getBalance(wallet)` for ETH.
- Quote: `QuoterV2.quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)`. `amountIn` in wei, `amountOut` in USDC 6-dec. Path bytes: `WETH ++ 0x000BB8 ++ USDC` = `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2000BB8A0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48`. **Confirmed working** (quote for 1 ETH succeeded).

Swap (the only transaction):
```
SwapRouter.exactInput((bytes path, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum) params) payable
```
Send with `value = amountIn` (wei), recipient = wallet. **Confirmed working end-to-end**: the call encoded, routed, and executed; it reverted only with "Too little received" when I set a deliberately too-high `amountOutMinimum` (2889e6 for 1 ETH). No revert with `sqrtPriceLimitX96: 0`-style errors — this path uses `amountOutMinimum`, not a price limit.

### Swap action (one signature, one call — no approve, no batch needed)
1. `SwapRouter.exactInput({ path: WETH..000BB8..USDC, recipient: wallet, deadline: now + ~600s, amountIn: wei amount, amountOutMinimum: quote * 99 / 100 }, value = amountIn)`.
   - This enforces the ≤1% slippage: `amountOutMinimum = quote - quote/100n` (bigint math; quote from `quoteExactInput`).
   - On success, `amountOut` returned; refresh balances after.

### UI/parse notes
- Parse typed "1.5" without floats: split on ".", `parseUnits(parts[0] + (parts[1]?.padEnd(18,'0')... )` — safest: manual bigint: `whole*10^18 + frac padded/truncated to 18 digits`. Reject >18 decimals or non-numeric input.
- `receive`: display `quoteOut` with 6 decimals (`formatUnits(q, 6)`), requote on amount change (debounced), disable `swap` while quote is stale/loading or if `quoteOut * 100 < something`… simply: disable when no valid quote or ETH balance insufficient (`client.getBalance < amountIn`).
- Show `eth-balance` as number first ("10 ETH" not "Balance: …"), same for `usdc-balance` (6 dec), `receive` (6 dec, e.g. "2,891 USDC").

### Traps found
- **Do not use UniversalRouter** `0x3fC91…7FAD`: every `execute(bytes,bytes[],uint256)` attempt failed at encoding with "hex_.startsWith is not a function" (the sim harness/encoding chokes on its nested struct bytes; the Safe would need raw calldata). Use SwapRouter instead.
- `quoteExactInputSingle` (single struct) reverts on-chain here even though it exists in the ABI — use `quoteExactInput` with the packed path.
- USDC/WETH pool 500 exists (`factory.getPool` → `0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640`) but that's irrelevant; path encoding `0x…WETH 000BB8 0x…USDC` is what quote + swap both accept.
- USDC has 6 decimals, WETH/ETH 18 — min-amount math in bigint only.
- Deadline in seconds; pass a generous deadline (e.g. `now + 600`).
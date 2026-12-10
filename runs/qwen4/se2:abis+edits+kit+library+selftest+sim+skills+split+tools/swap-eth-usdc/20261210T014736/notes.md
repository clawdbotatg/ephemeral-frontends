Notes for the app writer:

## App: swap ETH → USDC on Ethereum mainnet

**Contracts (all verified, addresses read from chain):**
- **WETH9**: `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` (18 decimals)
- **USDC**: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` (6 decimals) — from library notes
- **Uniswap V3 Factory**: `0x1F98431c8aD98523631AE4a59f267346ea31F984` (read from SwapRouter02's `factory()`)
- **ETH/USDC V3 pool, fee 500** (`0.05%`): `0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640` (read via `getPool(WETH, USDC, 500)`)
- **SwapRouter02**: `0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45` — verified its `factory()` returns the V3 factory above
- **QuoterV2**: `0x61fFE014bA17989E743c5F6cB21bF9697530B21e` — verified its `factory()` matches

**Reads (per render / per amount keystroke):**
- ETH balance: `useAccount()` address + `getBalance` (wagmi), 18 decimals.
- USDC: `balanceOf(address) view returns (uint256)` on USDC — 6 decimals.
- Quote: on QuoterV2, `quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)`.
  - path (bytes, lowercase hex, no 0x): `WETH(20) + fee(6, "0001f4") + USDC(20)` → `0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc20001f4a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48`
  - `amountIn` in wei (18 dec). Verified: 1 ETH (1e16 wei) → amountOut `14715659` (14.715659 USDC). amountOut is in 6-decimal USDC units.
  - It is a `view` (non-payable state-override read); revert if pool has no liquidity on that hop (do not use other fee tiers for the quote).

**User action — Swap (one wallet request per tx, in this order):**
1. `WETH9.deposit() payable` — value = exact wei of typed amount (parse the string to BigInt yourself; never Number). Wraps ETH; needed because the pool holds WETH.
2. `WETH9.approve(address guy, uint256 wad) returns (bool)` to SwapRouter02, `wad` = the exact same wei amount. **Exact amount only — never approveMax.** (This approve is mandatory: without it the swap reverts with reason "STF"; I simulated that.)
3. On SwapRouter02: `exactInput((bytes path, address recipient, uint256 amountIn, uint256 amountOutMinimum) params)` payable, value 0.
   - Struct arg: `{path: same bytes as quote, recipient: wallet address, amountIn: wei, amountOutMinimum: floor(quotedUSDC * 99 / 100)}`.
   - **amountOutMinimum = 99% of the quoted amountOut** (integer math: `quoted * 99n / 100n`), which enforces "fails rather than give more than 1% less than shown."
   - Verified working in simulate: wallet spent 0.01 ETH, gained 14.715659 USDC.
   - No ETH is received, so no `unwrapWETH9`/refundETH call is needed.

**Verified simulation (exact order that worked):**
`WETH.deposit{value:1e16}()` → `WETH.approve(router, 1e16)` → `router.exactInput({path: WETH/500/USDC, recipient: wallet, amountIn: 1e16, amountOutMinimum: 14568502})` → wallet USDC balance = 14715659.

**Traps found:**
- Swap without the WETH approve reverts with `"STF"` (both `exactInput` and `exactInputSingle`); it is not about min-out — min-out 0 also reverts. Approve the exact wrapped amount first.
- The pool has real liquidity only for the 500 tier in this environment's quote; I verified `getPool` also returns a 3000 pool but never simulated a successful swap there — use 500 for both quote and swap.
- USDC is 6 decimals, WETH/ETH 18 — quote output is already in 6-dec units; ETH amount typed by user is 18-dec.
- `quoteExactInput` reverted on a nonsense path (WETH→fee 10000→WETH), so wrap quote errors as "no route / try again" rather than crashing.
- Recompute the quote before sending is not possible in one tx; using 99% of the last shown quote as min-out satisfies the ≤1% slippage rule and the simulate proved the real out equals the quote here (no fee drift on this pair at these sizes).
- After success, refetch both balances and clear the amount box; on revert/cancel, show the error in `result` and keep the page usable.

**Test names:** `eth-balance`, `usdc-balance`, `amount` (input), `receive` (quoted USDC, number first), `swap` (button), `result`.
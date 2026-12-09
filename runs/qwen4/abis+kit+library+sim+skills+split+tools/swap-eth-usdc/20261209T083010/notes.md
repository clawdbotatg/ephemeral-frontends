Everything is verified. Notes for the writer:

```
Notes: ETH → USDC swap on Uniswap V3 (Ethereum mainnet)

Addresses (all checked by reading them on chain):
- USDC: 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 — symbol/decimals verified: USDC, 6 decimals.
- WETH: 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2 — symbol verified: WETH (18 decimals, standard).
- Uniswap V3 SwapRouter: 0xE592427A0AEce92De3Edee1F18E0157C05861564 (verified, name "SwapRouter", has exactInputSingle payable).
- Uniswap V3 QuoterV2: 0x61fFE014bA17989E743c5F6cB21bF9697530B21e (verified, name "QuoterV2").
- Pool for WETH/USDC 0.05% fee tier exists and quotes fine (1e18 wei in → 1434177893 USDC out, i.e. 1 ETH ≈ 1434.18 USDC at quote time).

Reads:
1. Wallet ETH: wallet's native balance via client/wagmi getBalance (wei, 18 decimals).
2. USDC balance: USDC.balanceOf(wallet) view returns (uint256) — 6 decimals, raw units.
3. Quote while typing (debounced), QuoterV2:
   function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)
   NOTE: it is NON-payable view; args must be given as the struct. Use:
   { tokenIn: WETH, tokenOut: USDC, amountIn: weiBigInt, fee: 500, sqrtPriceLimitX96: 0 }
   Returns amountOut first, in USDC base units (6 decimals).
   Struct arg in this tool style: pass as JSON object string; in viem pass the object.
   If the quote reverts (no liquidity/amount too big), show "—" and disable swap.

Transaction (one call, one signature — NO approval needed, NO WETH wrap):
- exactInputSingle is payable and accepts native ETH directly (tokenIn = WETH address is fine; router wraps value automatically, no WETH.approve needed). Verified in simulate:
  to: SwapRouter, value = amountIn wei, args:
  function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)
  params = {
    tokenIn: WETH (0xC02aaA...56Cc2),
    tokenOut: USDC (0xA0b8...eB48),
    fee: 500,
    recipient: wallet,
    deadline: large future timestamp (seconds), e.g. BigInt(Math.floor(Date.now()/1000)) + 1800n,
    amountIn: user's wei amount (bigint, from string math: parse "1.5" → 15n * 10n**17n; never parseFloat),
    amountOutMinimum: minOut,
    sqrtPriceLimitX96: 0
  }
  value: amountIn (same wei number) — MUST equal amountIn exactly.

Slippage (fail rather than give >1% less):
- At send time, re-quote with quoteExactInputSingle for the same amountIn, take amountOut as the "shown" quote.
- minOut = shown * 9900n / 10000n (bigint, 1% less). Pass that as amountOutMinimum. If the chain gives less than that, the tx reverts → user keeps ETH, error shown.
- Display "receive" while typing from the debounced quote (6-dec → format as e.g. "1434.18 USDC", bigint math only).

Simulate-verified flow (wallet had 10 ETH):
1. Single call: SwapRouter.exactInputSingle with value = 0.001 ETH, amountIn = 1000000000000000, fee 500, minOut 1420000 → succeeded; wallet lost 0.001 ETH and gained 1.434221 USDC. So: one transaction, no approve step.
(An earlier attempt with amountIn = 1 ETH and stale minOut from a different quote failed — confirming the minOut must come from a fresh quote at send time.)

Traps:
- Do NOT send WETH.approve — unnecessary; ETH goes as call value. Adding an approve would waste a step.
- value must exactly equal amountIn; router wraps precisely that much.
- fee is 500 (0.05%), a uint24/number.
- quoteExactInputSingle is a view; do it through the wallet's client read, not a tx.
- After tx lands, refetch ETH balance, USDC balance, and re-quote (invalidate react-query keys).
- Disable Swap when: amount empty/≤0, amount > ETH balance, quote failed, or quote ≤ shown*9900/10000 can't be met (i.e. any quote error). Show errors in data-test="result".
- Amount parsing: split the input string on ".", integer part * 10^18 + padded fraction, all BigInt. Reject invalid strings.
- USDC display: raw / 1e6 with bigint scaling; format to at most 6 decimals without floats.
- Deadline in seconds (unix), generous buffer.
- Cancel/refusal from the wallet: catch and show a short error in data-test="result", keep the app usable.

Test names placement:
- eth-balance: element whose text starts with the ETH number (e.g. "10 ETH").
- usdc-balance: starts with USDC number.
- amount: the input.
- receive: element starting with the quoted USDC number.
- swap: the button.
- result: success/error text element.
```
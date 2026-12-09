The swap works. Notes for the app writer:

```
## Addresses (all verified on chain)
- Uniswap V2 Router02 (Ethereum mainnet, chain 1): 0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D  — verified; has swapExactETHForTokens, getAmountsOut, factory(), WETH().
- WETH (mainnet): 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2 (18 decimals) — path token only, never approved or sent.
- USDC (mainnet): 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48, 6 decimals (library note; quote units match).

## Reads (through the wallet's client)
1. ETH balance: wallet's own address via `balance` — eth_getBalance (viem `getBalance`). Units: wei.
2. USDC: `function balanceOf(address) view returns (uint256)` on USDC contract. 6 decimals.
3. Quote, on router, re-run as the user types (debounce fine):
   `function getAmountsOut(uint256,address[]) view returns (uint256[])`
   args: [amountInWei, ["0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2","0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"]]
   Returns amounts[0] = ETH wei in, amounts[1] = USDC 6-dec out.
   Checked live: 1e18 wei → "1440529527" USDC (≈1440.53 USDC per ETH).

## Amount parsing (no floats)
Parse the typed string with integer math: split on ".", digits after dot beyond 18 are ignored/truncated.
wei = whole * 10^18 + frac padded/truncated to 18 digits (use BigInt string math).

## Slippage (fail rather than give >1% less than shown)
amountOutMin = quote * 99n / 100n, computed from the quote the UI last showed (store it; recompute on submit for safety).
This is exact integer math and is the on-chain guarantee.

## User action: Swap (ONE tx, no approve needed — native ETH)
Single call to router, value = amountInWei:
`function swapExactETHForTokens(uint256,address[],address,uint256) payable returns (uint256[])`
args: [amountOutMin, [WETH, USDC], WALLET_ADDRESS, deadline]
deadline: blockTimestamp + 600 (or a far-future number; I used 99999999999 and it worked).
Simulated successfully: value 1e18, amountOutMin 1426124231 → wallet got +1440.529527 USDC, −1 ETH. Wallet receives USDC directly (to = wallet address), no ERC-20 approval anywhere.

## Pre-checks before enabling Swap button
- amountWei > 0, amountWei ≤ ETH balance (leave a tiny gas margin, e.g. require amountWei + 0 (router fee-free) but subtract nothing else is risky — simplest: disable if amountWei > balanceWei, and also disable if quote returned nothing).
- quote exists. Otherwise show a short error / disable.

## Traps
- getAmountsOut args: the address array must be exactly [WETH, USDC] in that order.
- Do NOT test with wrong wei magnitudes: 10000000000000000 = 0.01 ETH gave only 14.4 USDC; the min-out I passed was 99% of a 1-ETH quote, so it reverted INSUFFICIENT_OUTPUT_AMOUNT. Always compute amountOutMin from the same-amount quote.
- USDC is 6 decimals: display quote/1e6 with 2 decimals; balance/1e6.
- After the tx lands, refresh all three numbers (invalidate queries / re-read).
- If the user cancels, show a short error in the `result` element and keep everything else usable.
- Uniswap V2 router charges 0.25% fee built into the pool math; the getAmountsOut quote already includes it, so "shown vs received" slippage is only pool movement — the 1% floor is enough.

## data-test elements
- eth-balance: "<n> ETH" (number first)
- usdc-balance: "<n> USDC"
- amount: the ETH input
- receive: "<n> USDC" (quote)
- swap: button
- result: success/error text
```
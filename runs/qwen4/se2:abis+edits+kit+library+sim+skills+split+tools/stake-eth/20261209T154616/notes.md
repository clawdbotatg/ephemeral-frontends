## Notes: Stake ETH with Lido → wstETH (Ethereum mainnet)

### Contracts
- **wstETH**: `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0` — verified: `symbol()` = "wstETH", `decimals()` = 18. It is an ERC-20 **and** the staking endpoint.
- No other contracts, no approvals, no routers needed.

### Reads (all on wstETH contract unless noted)
- ETH balance: wagmi `getBalance` / `useBalance` on the account address (native ETH, wei).
- wstETH balance: `function balanceOf(address) view returns (uint256)` — 18 decimals.
- Rate (ETH per 1 wstETH): `function stEthPerToken() view returns (uint256)` — 18 decimals. Live value read: `1251473454955466183` ≈ **1.2515 ETH per wstETH**.
- Quote (ETH typed → wstETH received): `function getWstETHByStETH(uint256) view returns (uint256)` — input wei of ETH, output wstETH wei. Verified live: 1 ETH (`1000000000000000000`) → `799058099107331930` (0.799058 wstETH).

### User action: Stake (single transaction, no approve step)
1. Plain ETH transfer to the wstETH contract with `value = amount in wei`, **no data** (`data: "0x"`; in viem just `sendTransaction({ to: wstETH, value })`). The contract stakes with Lido and mints wstETH to the sender in the same call.

**Simulated and confirmed working:** transfer of 1 ETH → wallet −1 ETH, +0.79905809910733193 wstETH minted; `balanceOf(WALLET)` afterwards = `799058099107331930`.

Do **not** call Lido's own `submit` — that mints stETH (a growing balance), not wstETH.

### Validation before enabling the button
- Amount parses from a string with `parseEther` (whole coins in; never `Number`/float on an amount). Reject empty, ≤ 0, non-numeric input.
- Need `amount ≤ wallet ETH balance` (disable button / short error otherwise).
- `getWstETHByStETH` result must be > 0.

### Refresh after landing
On transaction receipt: refetch ETH balance, `balanceOf(wallet)`, `stEthPerToken()`, and `getWstETHByStETH` (invalidate the quote query / `refetch`); clear the amount; show success in `result`. On revert or user rejection show the error in `result`, app stays usable.

### Traps
- wstETH and ETH are both 18 decimals, but the **rate is ~1.25**: the received amount is *less* than the typed ETH. Show ~6 decimal places on `receive`; don't display it as 1:1.
- `result` element must contain the error text on failure (rule 7) and the success text after landing (rule 8).
- Numbers first in their elements: `eth-balance` = "10 ETH"-style, `rate` = "1.2515 ETH", `receive` = "0.799058 wstETH".
- One user action = one wallet request: the stake is a single transaction; the quote/rate are read-only `useReadContract`/queries, not wallet requests.

### Test names recap
`eth-balance`, `wsteth-balance`, `rate`, `amount` (input), `receive`, `stake` (button), `result`.
## Notes for the app writer

### Contracts (all Ethereum mainnet, verified with tools)

| Address | What it is |
|---|---|
| `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0` | Lido **wstETH** token, **18 decimals**. Staking happens by sending plain ETH to this contract; it mints wstETH to the sender in the same call. |

No other contract is needed. ETH balance comes from the wallet's own balance (wagmi `useBalance` / SDK chain reads through the wallet). No ERC-20 balance call needed for ETH; for wstETH use `balanceOf`.

### Functions (checked live)

Reads:
- `function stEthPerToken() view returns (uint256)` on wstETH — ETH per 1 wstETH, 18 decimals. Live value right now: `1251473454955466183` ≈ **1.2515 ETH per wstETH**. Divide by 1e18 as bigint for display.
- `function balanceOf(address) view returns (uint256)` on wstETH — 18 decimals.
- `function getWstETHByStETH(uint256 _stETHAmount) view returns (uint256)` on wstETH — takes wei of ETH, returns wei of wstETH, 18 decimals. Live check: 1 ETH → `799058099107331930` (0.79905809 wstETH). Use this for the live "receive" preview instead of computing it yourself.

Sends:
- **One call, no approval**: plain ETH transfer to the wstETH contract. Signature for the Safe Apps SDK / viem: `to: 0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0`, `value: <wei>`, **no data** (`data: "0x"`). Simulated and confirmed working: sending 1 ETH deducted 1 ETH and minted exactly 0.79905809910733193 wstETH to the wallet (`balanceOf(WALLET)` matched `getWstETHByStETH`).

### User action: Stake

1. Single call: plain ETH transfer (value = parsed wei of the typed amount, no data) to the wstETH contract. That's the whole batch — one wallet signature, no approve.
2. On success: show the tx hash / "Staked", then invalidate/refetch the wstETH `balanceOf`, ETH balance, rate, and receive preview.

### Parsing amounts (rule 5)

Parse the typed string with pure bigint math (no floats): split on `.`, integer part × 10^18 + padded fractional part (pad/truncate to 18 digits). Reject more than 18 decimal places or malformed input.

### Pre-flight checks (rule 6)

- Amount parses to > 0 wei.
- Typed ETH ≤ wallet ETH balance (a plain transfer fails if it exceeds; optionally leave nothing for gas — the test wallet has 10 ETH; safest is to require amount ≤ balance − small gas buffer, or just disable when amount > balance).
- Disable `stake` while the input is invalid, empty, too large, or a tx is pending.

### Traps

- **Do not** call Lido's `submit` — it mints stETH, not wstETH. The library note and my simulation both confirm the plain-transfer-to-wstETH path is the correct one.
- wstETH has 18 decimals (same as ETH here, but still parse/display with bigint, 1e18).
- The rate is > 1 ETH per wstETH (~1.2515), so the receive preview is *smaller* than the input — that's correct, not a bug.
- The user's wallet address and chain come from the Safe Apps SDK, not from `window.ethereum`.
- Result element `data-test="result"` should hold either the success message or the short cancellation/refusal error; keep the app usable either way.

### Test names placement

`eth-balance` (number first, e.g. "10 ETH"), `wsteth-balance` (number first), `rate` (number first, e.g. "1.2515 ETH"), `amount` (input), `receive` (number first), `stake` (button), `result` (message area).
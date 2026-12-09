All verified. Notes for the app writer:

## App notes: Stake ETH with Lido → wstETH (Ethereum mainnet)

### Contracts
| Address | What it is |
|---|---|
| `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0` | Lido **wstETH** token. Verified: `symbol()` = "wstETH", `decimals()` = 18. This is the only contract the app touches. |

No approve step and no second contract are needed — staking is a single plain ETH transfer to the wstETH contract; it stakes with Lido and mints wstETH to the sender in that one call (confirmed in simulate).

### Reads (all on the wstETH contract, all verified)
- `function balanceOf(address) view returns (uint256)` — wallet's wstETH, **18 decimals** (ERC-20 balance).
- `function stEthPerToken() view returns (uint256)` — ETH per 1 wstETH, **18 decimals**. Live value read: `1251398161379955310` → ≈ 1.2514 ETH per wstETH. Display as `Number(rate) / 1e18` with ~4 decimals, e.g. "1.2514 ETH".
- `function getWstETHByStETH(uint256 stETHAmount) view returns (uint256)` — returns wstETH wei for an ETH amount. Verified: `getWstETHByStETH("1000000000000000000")` → `"799106176484444557"` (0.799 wstETH). Use it live to fill the `receive` preview instead of doing rate math locally; result is 18 decimals.
- Wallet ETH balance: `walletClient.getBalance({ address })`, wei.

### User action: Stake
One transaction (so one wallet signature, and no batch needed):
1. Plain ETH transfer to `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0` with `value` = typed amount in wei, `data: "0x"`, **no gas limit issues**.

Simulate result: sent 1 ETH, wallet ended with `-1 ETH, +0.799106176484444557 wstETH`. `balanceOf` afterwards matched. Nothing else moves.

In Safe Apps SDK terms this is a single transaction: `{ to: WSTETH, value: wei, data: '0x' }`.

### Amount handling
- Parse the typed string ("1.5") with pure string math: split on ".", integer part × 10^18 + padded fractional part, all in `bigint`. Never `parseFloat`/`Number` for anything sent on chain.
- Reject ≤ 0, non-numeric, and more than 18 fractional digits.

### Validation before enabling `stake`
- ETH balance > typed wei (ideally keep a small buffer, e.g. require typed wei < balance, and note the tx also needs gas — Lido's deposit is ~fine but leaving gas headroom is safer; a simple check `typedWei <= balance` plus relying on the wallet to reject otherwise is acceptable; the task only requires blocking obviously-invalid sends).
- Amount parses and is > 0.
- `receive` preview > 0.

### UI/data-test mapping
- `eth-balance`: ETH balance (format from wei, e.g. "10 ETH").
- `wsteth-balance`: wstETH balanceOf, 18 dp.
- `rate`: stEthPerToken / 1e18, e.g. "1.2514 ETH per wstETH" — put the number first.
- `amount`: text input for ETH.
- `receive`: `getWstETHByStETH(amountWei)` result formatted (e.g. "0.7991 wstETH"). Recompute on every keystroke (a `useQuery` keyed on the parsed wei is fine).
- `stake`: button; disabled unless valid; shows spinner while pending.
- `result`: after the tx is mined, invalidate the ETH balance, wstETH balance, rate and receive queries and show "Staked X ETH" message; on rejection show "Cancelled"/short error.

### Traps
- Do **not** call Lido's stETH `submit` — that yields stETH, not wstETH. Plain transfer to wstETH is the correct path (library note + simulate confirmed).
- wstETH is 18 decimals like ETH, but do not assume; the preview must come from `getWstETHByStETH`, not local division, since 1 wstETH ≠ 1 ETH (rate ≈ 1.2514).
- No approval exists in this flow — do not add one.
- After success, refetch everything: wstETH balance changes and the rate is a live view.
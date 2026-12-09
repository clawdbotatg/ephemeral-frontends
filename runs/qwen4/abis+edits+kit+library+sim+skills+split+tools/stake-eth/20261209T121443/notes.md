All verified in one transaction path. Writing notes.

## Notes for the app writer

### Contracts (Ethereum mainnet, verified by reads)
- **WstETH**: `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0` — ERC-20, **18 decimals** (confirmed via ABI). No token0/token1 or router needed.
- No other contracts. No approvals anywhere — staking is a plain ETH transfer to the WstETH contract, which stakes with Lido and mints wstETH to the sender in the same call (library note, confirmed by simulation).

### Reads (all checked live)
- `function stEthPerToken() view returns (uint256)` on WstETH → **ETH per 1 wstETH, 18 decimals**. Live value: `1251398161379955310` (≈ 1.2514 ETH per wstETH). Format like `rate = formatUnits(r, 18)`, e.g. 6 decimals shown.
- `function balanceOf(address) view returns (uint256)` on WstETH → wstETH held, 18 decimals.
- ETH balance: wallet's native balance (viem `getBalance` through the wallet's client), in wei → `formatUnits(x, 18)` for display.

### Compute (no on-chain call needed)
- Preview of wstETH for a typed amount: `wstETHOut = ethWei * 10n**18n / stEthPerToken`. (Live: 1 ETH → 0.7991… wstETH; `getWstETHByStETH(1e18)` gives the same.) Use bigint only.
- Parsing input: parse the typed string manually into wei (split on ".", whole part × 10^18 + fractional digits padded/truncated to 18) — never `Number()`/`parseFloat` on amounts.

### User action: Stake (one transaction, one signature)
1. Send a plain ETH transfer to `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0`, `value` = the parsed wei, **`data: "0x"` (empty calldata)**. No approve, no other calls — single call, so one batch of one is fine.
   - Simulated with 1 ETH: succeeded; wallet −1 ETH, +0.799106176484444557 wstETH (`balanceOf` afterwards = `799106176484444557`). Confirmed wstETH (not stETH) is received.
   - In the Safe Apps SDK: `safeAppsSdk.txs.sendTransactions({ transactions: [{ to: WSTETH, value: weiHex, data: "0x" }] })`.

### Pre-flight checks (disable button / show error)
- Amount parses to > 0 wei.
- `ethWei <= wallet ETH balance` (require strictly ≤; the contract takes exactly `msg.value`, so no buffer needed).
- WstETH contract accepts any positive amount; no minimum found, but keep the > 0 check.

### After the transaction
- Refresh `balanceOf`, `stEthPerToken`, and the ETH balance; show success in `result`, e.g. "Staked 1 ETH → 0.799… wstETH".

### Traps
- **Do not use Lido's `submit`** — that mints stETH (rebasing), not wstETH. Plain transfer to the WstETH contract is the correct path (library + simulation confirm).
- WstETH has **no receive/fallback for tokens**; the ETH transfer is native value only, empty data.
- No approval step exists — rule 4 (exact approve) does not apply here; there is nothing to approve.
- Cancellation/rejection from the Safe → catch the error, show a short message in `result`, keep the app usable.
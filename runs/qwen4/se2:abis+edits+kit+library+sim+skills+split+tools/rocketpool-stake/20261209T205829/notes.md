## Notes for the app writer (Rocket Pool: stake ETH → rETH, mainnet)

**Contracts (all verified with the tools; addresses copied from tool output):**

| Address | What it is |
|---|---|
| `0xae78736Cd615f374D3085123A210448E74Fc6393` | rETH token (`RocketTokenRETH`), **18 decimals**. Confirmed by reading `symbol() = "rETH"` and `decimals() = 18`. |
| `0xce15294273cfb9d9b628f4d61636623decdf4fdc` | `RocketDepositPool` (marked **IN USE**, 4 events/day). This is the contract to send ETH to. |

**Functions to read (all confirmed working):**

- Wallet ETH: `useAccount()` + `getBalance` (wagmi) — plain 18-dec wei. Test name `eth-balance`.
- Wallet rETH: `rETH.balanceOf(address) view returns (uint256)` — 18 decimals. Test `reth-balance`.
- Rate: `rETH.getExchangeRate() view returns (uint256)` — **18 decimals, ETH per 1 rETH**. Live value read: `1177398086367897581` → 1 rETH ≈ 1.1774 ETH. Show with ~4 decimals. Test `rate`.
- Receive preview: `rETH.getRethValue(uint256 _ethAmount) view returns (uint256)` — input wei of ETH, output **wei of rETH (18 dec)**. Live check: 1e18 wei ETH → `849330410485764452` rETH. Use this for the `receive` preview instead of dividing yourself. (Sanity: `1e18 / rate` ≈ same, 0.848906.)

**The stake (simulated successfully — one call only):**

`RocketDepositPool.deposit() payable returns (uint256)` sent **to `0xce15294273cfb9d9b628f4d61636623decdf4fdc`** with `value` = the wei amount, no data args.
Simulate result: wallet −1 ETH, **+0.84890574528052157 rETH** (wallet balance became 848905745280521570). rETH arrives at the wallet in the same tx.

**There is no approval step.** ETH goes in as native value; no ERC-20, so no `approve`, no WETH wrap. One wallet request per stake. (Rule 4 about exact amounts is satisfied: the value is exactly the typed amount.)

**User flow, in order:**
1. Read: `getBalance`, `rETH.balanceOf(wallet)`, `rETH.getExchangeRate()`, and `rETH.getRethValue(amountWei)` for the preview.
2. User types ETH in `amount` (e.g. "1.5") → parse with string math to wei (bigint: `BigInt(intPart) * 10n**18n + BigInt(fracPadded)`; never `parseFloat`/`Number` for the on-chain value). Preview `receive` from `getRethValue`.
3. Guard the button: valid positive number, ≤ ETH balance. Otherwise disable / show short error.
4. Send one tx: `deposit()` with `value: amountWei` to the pool. On success, show it in `result` and refresh balance/rate/receive (invalidate wagmi queries; rETH balance grows).
5. On revert/cancel: show the short error in `result`, keep the app usable.

**Traps found:**
- `0x00BaA9b41d2dFDB6439...` — no; note: sending `deposit()` with value to the **rETH token itself reverts** (simulated: revert). It must go to the DepositPool `0xce1529...`.
- Two `RocketStorage` addresses found (`0x1d8f8f...`, `0x681618...`) both returned address(0) for slot `0x61` — do not use them to resolve anything; hardcode the two verified addresses above.
- `getTotalPooledEth` and `getEth2DepositValue` do not exist / revert on this rETH token — use `getExchangeRate` and `getRethValue` only.
- rETH and ETH are both 18 decimals, but the rate is > 1: typed 1 ETH shows ~0.849 rETH, so the numbers differ noticeably; don't assume 1:1.
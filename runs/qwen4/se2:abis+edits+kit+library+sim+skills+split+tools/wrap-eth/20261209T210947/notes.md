Research complete. Notes for the app writer:

## Contract

- **WETH9 on Base**: `0x4200000000000000000000000000000000000006` — verified, read `symbol()` = "WETH", `decimals()` = 18. This is the only WETH the app needs; wrap/unwrap need no token approval (deposit is payable ETH, withdraw burns WETH from the caller directly). **No `approve` call anywhere.**

## Functions (all checked, all 18-decimals, `uint256 wad` = wei)

Reads:
- `function balanceOf(address) view returns (uint256)` on WETH9 — WETH balance, in wei.
- ETH balance: wagmi `useAccount().address` + native balance (wagmi's `useBalance` or equivalent) — wei, not a contract call.

Transactions (both verified working in simulate):
- Wrap: `function deposit() payable` on WETH9 — send the ETH as `value` (wei). No args.
- Unwrap: `function withdraw(uint256 wad)` on WETH9 — amount in wei.

## User actions

**Wrap** (one wallet request):
1. Send tx to WETH9: `deposit()` with `value` = amount in wei (parse the typed string with `parseUnits`, never `parseFloat`).

**Unwrap** (one wallet request):
1. Send tx to WETH9: `withdraw(wad)` with `wad` = amount in wei.

Both were simulated from the test wallet in this order (1 ETH deposit, then withdraw 0.5 ETH): both worked; afterwards `balanceOf(wallet)` = `500000000000000000` (0.5 WETH) and net wallet change −0.5 ETH. Wrapping mints 1:1, unwrapping burns 1:1; no fees.

## Validation before sending (rule 6)

- Parse amount with `parseUnits(input, 18)`; reject empty/invalid/negative/0 inputs, and any input with more than 18 decimals.
- Wrap: amount must be ≤ ETH balance minus a gas reserve (e.g. keep ~0.001 ETH; the test wallet starts with 10 ETH).
- Unwrap: amount must be ≤ WETH balance (also fine to keep gas since gas is paid in ETH — just check ≤ WETH balance).
- Disable the button and show a short error otherwise.

## UI

- `data-test="eth-balance"`: native ETH balance — number first, e.g. "10 ETH".
- `data-test="weth-balance"`: `balanceOf(wallet)` formatted with 18 decimals.
- `data-test="amount"`: the text input.
- `data-test="wrap"`, `data-test="unwrap"`: buttons.
- `data-test="result"`: success message or error.

## Traps

- The wallet is a Safe; use wagmi's `useAccount()` for the address, no connect flow, no `window.ethereum`.
- WETH is 18 decimals like ETH, so wei math is the same for both — but still format via `formatUnits`.
- On revert/cancel: catch the error, show it in `result`, keep the page usable.
- After a tx: refetch both balances (e.g. `refetch` the query / invalidate the balance query) and show success.
- Don't call `approve` — it exists on the ABI but is not needed and would only add risk.
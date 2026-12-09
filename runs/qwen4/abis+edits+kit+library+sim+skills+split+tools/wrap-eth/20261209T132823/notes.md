All checks done. Notes for the app writer:

## App: Wrap / Unwrap ETH ↔ WETH on Base

**Contracts (all verified by tools):**
- **WETH9 on Base:** `0x4200000000000000000000000000000000000006` — **18 decimals** (confirmed: deposit 1 ETH → `balanceOf` = `1000000000000000000`; after withdraw 0.5 the balance was `500000000000000000`).

**Functions (ABI confirmed via the `abi` tool):**
- Reads:
  - `function balanceOf(address) view returns (uint256)` on WETH → wei, 18 dec.
  - ETH balance: native `getBalance` for the Safe address (viem/wagmi), wei.
- Sends (both simulated and working from the test wallet):
  - **Wrap:** `function deposit() payable` on WETH, with the amount in wei as the call's `value`. No approve needed.
  - **Unwrap:** `function withdraw(uint256 wad)` on WETH, amount in wei. No approve needed.
  - `function decimals() view returns (uint8)` returns 18 if you want it live.

**User actions (each one transaction):**
1. **Wrap:** single call: `{ to: WETH, data: deposit(), value: amountWei }`.
2. **Unwrap:** single call: `{ to: WETH, data: withdraw(amountWei) }`.

No batching or approvals required — WETH9 `deposit`/`withdraw` need none.

**Amount parsing:** input is a decimal string ("1.5"). Use `parseUnits(input, 18)` from viem (bigint-safe); reject empty, non-numeric, ≤ 0. Never `parseFloat`.

**Pre-send checks (disable button / show error in `result`):**
- Wrap: amountWei > 0 and amountWei ≤ ETH balance minus an ETH buffer for gas (e.g. require amountWei ≤ ethBalance; then also check ethBalance − amountWei covers ~0.001 ETH, or just let the wallet fail — but the rules say check first, so subtract a gas buffer).
- Unwrap: amountWei ≤ WETH `balanceOf(Safe)`.
- Re-validate after `safe.getChainId()` is 8453; if not Base, show an error.

**After a tx:** wait for the receipt (`safeAppsSdk` / provider tx hash → poll or use the Safe Apps SDK's status), then invalidate the react-query keys for both balances (e.g. `queryClient.invalidateQueries()`), and set `result` to a success message.

**Traps:**
- Wallet is a Safe; address + chain come from `useSafeAppsSdk()` — never `window.ethereum`. Reads go through the wagmi client configured with the Safe Apps transport (`SafeAppProvider` / `safeAppProvider.getProvider()`), not a public RPC.
- WETH is 18 decimals like ETH, so 1:1 — but still keep everything in bigint wei.
- Show balances number-first in the elements, e.g. `1.5 ETH`, with `data-test="eth-balance"` / `data-test="weth-balance"`.
- Errors from the Safe SDK (user rejection) are objects; catch and show a short message in `data-test="result"`; app must stay usable.

**Test-name map:** `eth-balance` (ETH balance text), `weth-balance` (WETH balance text), `amount` (input), `wrap` (Wrap button), `unwrap` (Unwrap button), `result` (success/error message).
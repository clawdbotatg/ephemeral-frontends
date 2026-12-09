All verified. Notes below.

```tsx
// Notes for the writer — ETH <-> WETH wrap/unwrap on Base
```

## Notes (for the person who will write `src/App.tsx`)

### Contracts

| Address | What it is |
|---|---|
| `0x4200000000000000000000000000000000000006` | WETH on Base (verified on chain: `symbol`/`decimals` = 18; library note confirms; `balanceOf(WALLET)` read OK) |

The wallet's own address comes from the Safe Apps SDK (`SafeProvider`'s `safeInfo.sender`); the network (chainId 8453, Base) also comes from the SDK. No RPC URL, no `window.ethereum`.

### Functions (all checked with the tools)

Reads:
- `function balanceOf(address) view returns (uint256)` on WETH — wei, 18 decimals. Checked: returns `"0"` for the test wallet.
- ETH balance: wagmi/viem `getBalance` (native balance in wei, read through the wallet's provider).

Transactions (both simulated successfully):
- Wrap: `function deposit() payable returns ()` on WETH, sending the ETH as call `value` (wei, 18 decimals). Simulated: wallet −1 ETH, WETH balanceOf = `1000000000000000000`.
- Unwrap: `function withdraw(uint256 wad) returns ()` on WETH, `wad` in wei. Simulated after a wrap: WETH balance back to `0`, net wallet change zero (WETH in, ETH out).

No approve is ever needed — WETH's deposit/withdraw are native to the contract.

### User actions

- **Wrap "1.5"**: parse `"1.5"` to wei as bigint entirely with strings — split on `"."`, e.g. `BigInt(whole) * 10n**18n + BigInt(paddedFrac.slice(0,18))`; never `parseFloat`. Then one batch via `safeAppsSdk.tx.batchTransactionCalls` (or the Safe Apps provider's equivalent) containing a single call: `{ to: WETH, value: weiHex, data: "0xd0e30db0" }` (empty `deposit()` selector; viem `encodeFunctionData({abi, functionName:"deposit"})` works too). One signature.
- **Unwrap "1.5"**: same parse, then one call: `{ to: WETH, data: encodeFunctionData withdraw(wei) }`. One signature.

### Pre-send checks (before asking the wallet)

- Amount parses to a positive bigint; input matches `/^\d+(\.\d+)?$/` (reject negatives, exponents, empty).
- Wrap: `wei <= ethBalance` (or `ethBalance − smallGasBuffer`, but the test wallet has plenty; a plain `<=` check plus the on-wallet rejection fallback is fine).
- Unwrap: `wei <= wethBalance`.
- Disable the button or show a short inline error otherwise.

### After a transaction

Wait for the tx to be mined/executed (SDK returns a hash; poll with the provider's `waitForTransaction` or react-query `refetch`), then show success in `result` and invalidate the balance queries so ETH and WETH numbers refresh.

### Traps

- WETH is 18 decimals, so parse amounts with string math only — rule 5.
- The wallet is a Safe: ETH value rides in the batch call's `value` field, not as a separate transfer.
- User rejection → short error in `result`, page stays usable (rule 7).
- `read` of `withdraw` fails (it's non-view) — expected, not a problem; the simulate confirmed it works.

### Test names

`eth-balance` (element text starts with the number, e.g. "10 ETH"), `weth-balance`, `amount` (input), `wrap` (button), `unwrap` (button), `result` (success/error text).
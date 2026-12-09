All verified. Notes:

```
# App: send native ETH from the Safe wallet

## Environment / addresses
- The chain is whichever network the Safe Apps SDK reports; do not hardcode a chain id.
  Get chain id, Safe address and the Safe Apps provider/SDK from the SDK:
  `new SafeAppsSDK()` → `sdk.safe.getInfo()` returns `{ safeAddress, chainId, ... }`.
  Build the viem client from the wallet's own transport (`@safe-global/safe-apps-provider`
  `SafeAppsProvider` / `getAllProvider()`), never a public RPC.
- No app-specific contracts are needed. The only "address" used is the user-typed recipient.
- ETH is 18 decimals. Use `parseEther(userString)` / `formatEther(wei)`; never Number() an amount.

## Reads
- Wallet ETH balance: `client.getBalance({ address: safeAddress })` → uint256 wei (18 dec).
  (A plain EOA-style balance; no contract call, so no ABI needed.)
- Recipient validation: `isAddress(trimmed)` from viem.

## The one user action: Send ETH
Exactly ONE wallet request, one transaction (no batching needed, no approve needed):
  - `sdk.safe.sendTransaction({ to, value })` where `to` = recipient address (checksummed),
    `value` = wei as a numeric string (e.g. parseEther result as string, or wei bigint → SDK accepts
    string/number; pass `value: String(parseEther(amount))`).
  - Data is empty ("0x"). This is a plain native transfer executed by the Safe.
- Verified in simulate: a plain ETH transfer with value works
  (`{"to": recipient, "value": "1000000000000000000"}` → wallet -1 ETH).
  A transfer to `0x...01` failed — that address is a precompile; nothing to do with the app,
  just don't let tests target it. Any normal EOA/contract recipient works.

## UI / validation (before enabling Send)
- Balance element `data-test="balance"` must start with the number, e.g. "9.98 ETH".
- Inputs: `data-test="to"` (address), `data-test="amount"` (ETH string).
- Disable Send when: address invalid (`isAddress` false), amount empty/≤0 or unparseable
  (regex: optional digits, one dot, ≤18 decimals; reject e/E notation to keep it exact),
  or amount (wei) + a small gas allowance > balance. Simplest safe check: require
  `amountWei < balance` (strictly less), since a Safe transaction needs gas from the wallet.
  Show a short message instead of sending.
- Send flow: parse → call `sendTransaction` → await `sdk.safe.getTransactions(...)` /
  poll the tx receipt via `client.waitForTransactionReceipt({ hash })` (or the tx hash the SDK
  returns and wait on it).
- Success: write into `data-test="result"` something like "Sent 1.5 ETH to 0x…", then invalidate
  the balance query (`queryClient.invalidateQueries()`) and re-fetch so the balance refreshes.
- Failure / user rejection: SDK throws (code -32004 / user rejected, or Safe rejects). Catch,
  write a short error into `result`, keep inputs and the app usable. Clear any prior success text
  when starting a new send.

## Traps
- No `window.ethereum`; everything through SafeAppsSDK/provider.
- `value` must be exact wei string; `parseEther` throws on bad input — wrap in try/catch.
- Checksum the recipient (`getAddress`) before putting it in `to` (isAddress strict mode fails on
  lowercase non-EIP-55 strings only when `strict: true`; use `isAddress(s)` default and
  `getAddress(s)`).
- Never unlimited anything — not applicable here (native ETH, no approvals).
- Don't send with value 0 or when amount ≥ balance; both would fail on-chain or burn gas.
- After the tx lands, refresh balance (the test checks the balance number element).
```
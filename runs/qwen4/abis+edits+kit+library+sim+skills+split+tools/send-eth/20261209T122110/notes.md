Notes for the app writer — this app needs no contracts; it only moves native ETH.

## Contracts used
None. The only "address" is the user-typed recipient. No token approvals, no vaults, no registry reads.

## How the wallet and network come in
- Wallet address and chainId come from `new SafeAppsSDK().safe.getSafeInfo()` (SDK 9): `{ safe: address, chainId: number }`. There is no `window.ethereum` and no public RPC — build the viem/wagmi transport through the Safe Apps provider (`@safe-global/safe-apps-provider` wraps the SDK), or just use `safeAppsSdk.eth.getBalance()` / `safeAppsSdk.tx.sendTransaction()` directly, which is the simplest path and satisfies "read the chain through the wallet only".

## Functions to read
- `balance`: native balance in **wei** (18 decimals). Either `safeAppsSdk.eth.getBalance({ address: safe })` or a viem client `getBalance({ address: safe })`. Render as ETH: divide by `10n ** 18n` with `formatEther` (display only — never parse the typed amount through floats).

## User action: Send ETH (one call, one signature)
1. Single transaction: `safeAppsSdk.tx.sendTransaction({ to, value: weiString, data: "0x" })` — verified in simulate: a plain ETH transfer of 1 ETH from the 10-ETH test wallet works ("Call 1 (plain ETH transfer): works. -1 ETH"). No approve step exists for native ETH; never add one.
2. After it lands: invalidate/refetch the balance query so `balance` updates, and show success in `result`.

## Amount handling (no floats)
- Input is a whole/fractional decimal string like "1.5". Use viem `parseEther(amount)` on the **string**; it returns bigint wei exactly. Reject empty, non-numeric, negative, or >18-decimal-place input before parsing.

## Pre-flight checks (before enabling Send)
- `to` matches `isAddress(to)` from viem.
- `to` is not the wallet's own address (Safe can reject self-send; just block it).
- Amount > 0 and parsed wei ≤ balance (rule 4's spirit: never send more than held; note the Safe balance minus gas could be short — if the tx reverts, show the error and stay usable).
- Disable the Send button otherwise.

## Errors / cancellation
- Wrap `sendTransaction` in try/catch. On user rejection or wallet refusal, put a short error message in `result` and leave the form usable.

## Traps found
- Nothing protocol-specific; no addresses to verify. The only verified fact is the plain transfer works. Keep it as a single `sendTransaction` (a batch of one is pointless, but if the SDK shape matters, one transaction is one signature either way).
- The `result` element should hold the message text first (e.g. "Sent 1.5 ETH to 0x…").
- `balance` element: number first, e.g. "10 ETH", not "Balance: 10 ETH".

Test names: `balance`, `to`, `amount`, `send`, `result` — put each on its element as `data-test`.
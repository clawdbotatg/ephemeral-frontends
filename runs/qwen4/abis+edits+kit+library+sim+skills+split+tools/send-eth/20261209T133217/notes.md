The transfer path is verified. Notes for the writer:

```
# App: send ETH from the wallet to an address

## Contracts
- None. This is a native ETH send. No addresses, no ABIs to read on chain.
- The only target is the address the user types (any address; a contract recipient that
  reverts on plain transfers would make the tx fail, but the chain is Base and no specific
  recipient is required by the task).

## Reads
- Wallet ETH balance: use the wallet's own client from the Safe Apps SDK
  (`safeAppsRpcProvider` / the provider `@safe-global/safe-apps-provider` gives you, or
  `useWalletClient` wired to it) and call viem's
  `getBalance({ address: walletAddress })`.
  - Returns wei (uint256, 18 decimals). Format for display with `formatEther` or
    `formatUnits(bal, 18)`; show e.g. "1.5 ETH" (number first in the element).
  - The network (chainId) also comes from the Safe Apps SDK (`safeInfo.chainId`); do not
    hardcode it and never use a public RPC.
  - Note: the test wallet itself exposes no view functions (reads on it return "0x"), so
    balance must go through the wallet's native balance read, not a contract call.

## User action: Send (one request to the wallet, one tx)
1. Validate locally:
   - `to` is a valid address (`isAddress` from viem).
   - Amount parses from the string without floats: split on ".", integer part * 10^18 +
     padded fractional part (<=18 digits) as BigInt. Reject empty, zero, negative-looking
     or non-numeric input.
   - `amountWei + 0` <= balance? (Gas for a plain value transfer from the Safe: simulate
     showed the wallet lost exactly the sent amount, e.g. -1.5 ETH for a 1.5 ETH send, so
     10 ETH balance allowed a 1.5 ETH send; still, disable Send when amountWei > balance
     and show a short "Not enough balance" instead of sending.)
2. Send ONE transaction via the Safe Apps SDK:
   `safeAppsSdk.tx.sendTransactions([{ to, value: amountWei (hex string or number), data: "0x" }])`
   - This is a plain value transfer, no contract call, so no approval is needed.
   - One call = one wallet request. Do not batch anything else with it.
3. Wait for the receipt (the SDK's sendTransactions resolves when the tx lands / use the
   returned hash with `waitForTransactionReceipt` on the wallet client). On success:
   show a success message in `result` and refetch the balance (`queryClient.invalidateQueries`
   or refetch the balance query) so every number on the page updates.
4. On rejection/error from the SDK: show a short error in `result` ("Cancelled" / the error
   message), keep the form usable, do not change the balance display.

## data-test names
- `balance` — element whose text starts with the number, e.g. "1.5 ETH".
- `to` — the address text input.
- `amount` — the ETH amount text input (whole/decimal coins, parsed to wei as above).
- `send` — the Send button (disabled while invalid, insufficient balance, or a tx pending).
- `result` — success message or error message.

## Verified in simulate
- Plain value transfer from the test wallet to an address with `data: "0x"` WORKS:
  1.5 ETH send → wallet changed by exactly -1.5 ETH. (A 1 ETH send to the wstETH
  contract also worked, so contract recipients that accept ETH are fine too.)
- The wallet starts with 10 ETH.

## Traps
- No `window.ethereum`; everything through the Safe Apps SDK/provider. Chain from
  `safeInfo.chainId`.
- Never use parseFloat for the amount; build wei from the decimal string with BigInt.
- `getBalance` is 18 decimals (wei).
- One signature per action: the whole send is a single transaction anyway.
- Recipients with no code receive ETH fine; a reverting fallback contract would make it
  fail — that's a chain-level failure, just surface the error.
```
## Notes for the app writer

### What the app does
Send native ETH from the Safe wallet to any address, any chain. No protocol contracts are needed — no tokens, no pools. The only addresses used are ones the wallet gives you (Safe address, chain id).

### Addresses
- **No fixed addresses.** Everything comes from the Safe Apps SDK:
  - `safeApps.safeAddress` → the wallet (source of the balance read).
  - `safeApps.chainId` → the network; use it with the Safe Apps provider's `getChain()` to get the RPC the wallet exposes. Never hardcode a chain or a public RPC.
- Do **not** use `window.ethereum`. Use `SafeAppProvider` from `@safe-global/safe-apps-provider` (it has `getConnection()`/`getProvider()`) or `safeAppsSdk.getConnection()`/`safeAppsSdk.getChain()` to build a viem `http` transport for reads.

### Functions used
- **Read:** none against a contract. The balance is the wallet's native balance: `getBalance({ address: safeAddress })` via viem with the wallet's transport. ETH is 18 decimals; balance is wei.
- **Send:** one transaction only — a plain value transfer from the Safe to the recipient. In the Safe Apps SDK that is:
  ```ts
  safeAppsSdk.sendTransactions({
    transactions: [{ to, value: parseEther(amount), data: "0x" }],
  })
  ```
  `value` is in **wei** (`parseEther` of the typed ETH string, e.g. "1.5" → 1500000000000000000n). No approvals are ever needed for a plain ETH transfer.

### Verified in simulate
- A plain ETH transfer (`data: "0x"`, value 1 ETH) from the test wallet **works**; the wallet lost exactly 1 ETH. The test wallet starts with 10 ETH.

### User actions
1. **Send ETH** (single action, single wallet request):
   1. Validate: `isAddress(to)` from viem; amount is a positive decimal string with ≤18 decimal places; `parseEther` result ≤ current balance minus an optional small buffer (or exactly ≤ balance — note the Safe may need a little ETH for gas, so warn/disallow when amount > balance is the safe check; do not subtract gas yourself, just disallow amount > balance and let the wallet fail with an error if gas is short).
   2. One `sendTransactions` call as above (a batch of one — keep it a batch in case you later add calls).
   3. On success: show "Sent X ETH to 0x…" in `result` and re-read the balance (invalidate the react-query key so `balance` refreshes).
   4. On revert/user cancel/rejection: catch the error, put a short message in `result`, leave inputs intact.

### Traps
- Never use `Number` on the amount; parse the typed string with `parseEther` (viem) which rejects bad decimals — catch that and show the error.
- The wallet's chain can be anything; never assume Base or a WETH address.
- The balance element must contain the number first, e.g. `1.5 ETH`.
- After a successful send, refresh the balance read (query invalidation or a fresh `getBalance`), don't just subtract locally.
- User rejection surfaces as an error from `sendTransactions`; keep the UI usable and show it in `result`.

### Test names
`balance` (number element, e.g. "10 ETH"), `to` (address input), `amount` (ETH input), `send` (button, disabled until `to` and `amount` are valid and amount ≤ balance), `result` (success or error message).
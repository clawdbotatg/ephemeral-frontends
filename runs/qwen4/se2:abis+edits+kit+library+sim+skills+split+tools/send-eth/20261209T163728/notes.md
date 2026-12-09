Research done. No contracts involved — this is a plain ETH transfer from the Safe.

## Notes for the app writer

### What the app does
Send native ETH from the wallet (a Safe smart account) to an arbitrary address, on whatever chain wagmi is connected to. No token contracts, no approvals, no ENS.

### Addresses
- **None needed.** The only "address" is the recipient typed by the user and the wallet's own address from `useAccount()`.
- Do NOT send to contract addresses that revert on plain ETH receive. I saw a plain transfer to `0x0000000000000000000000000000000000000001` **fail** (wallet lost only gas). A plain transfer to an EOA-style address worked fine.

### Reads
- **Balance**: wagmi `useBalance({ address: walletAddress })` (or `client.getBalance`). Returns wei (18 decimals). Display in ETH: divide by `10n ** 18n` using BigInt math only, never floats. Element: `data-test="balance"`, number first, e.g. `"10 ETH"`.

### Transaction sent (verified in simulate)
One transaction, one wallet request:
- `sendTransaction` (wagmi `useSendTransaction`) with:
  - `to`: recipient address (checksummed)
  - `value`: wei amount, computed with `parseEther(userInput)` — `parseEther` from viem handles the string with no floating point
  - no `data` (empty call), no `chainId` override needed (wallet's connected chain)

Simulate result: plain ETH transfer of 0.1 ETH to `0x1111111111111111111111111111111111111111` — **works**, wallet −0.1 ETH (plus gas). This is exactly the call the app should make.

### User flow
1. Read: wallet address + ETH balance (live, via wagmi/react-query).
2. User types recipient (`data-test="to"`) and amount in whole-ETH string (`data-test="amount"`).
3. Press Send (`data-test="send"`).

### Validation before sending (turn button off / show error, don't send)
- Recipient non-empty and passes `isAddress` (viem).
- Amount: matches a plain decimal pattern (e.g. `/^\d*\.?\d*$/`), parses with `parseEther`, is `> 0n`.
- `balance.value >= value +` nothing else needed; optionally require `value < balance` so the tx can't fail for lack of funds. Note gas comes from the balance too, so a send of the full balance would fail — either reserve a small buffer or just check `value < balance` and let a revert show as an error.
- Recipient not equal to the wallet's own address (optional but harmless).

### After the transaction
- Wait for the receipt (`useSendTransaction` → `sendTransactionAsync` then `client.waitForTransactionReceipt`, or refetch balance on success).
- On success: show in `data-test="result"` that it worked (include recipient/amount), clear the inputs, and refetch the balance (invalidate wagmi balance query) so `data-test="balance"` updates.
- On user rejection or revert: show a short error in `data-test="result"`, keep the form usable, don't clear inputs.

### Traps found
- The Safe is a contract wallet: no MetaMask, no connect button; address/chain from `useAccount()` only.
- Do not use public RPCs; all reads through the wagmi client.
- Amounts: user types a decimal string ("1.5"); use `parseEther` / BigInt wei math. Never `parseFloat`/`Number`.
- Plain ETH transfers to some contracts revert (verified: `0x...0001` failed). That's fine — surface it via the error path; the app itself doesn't need contract-specific handling.
- Balance element must lead with the number ("10 ETH", not "Balance: 10 ETH") per the test-name rules.

### Test names mapping
- `balance` — balance text, number first
- `to` — recipient address input
- `amount` — ETH amount input
- `send` — Send button (disabled when invalid)
- `result` — success message or error message
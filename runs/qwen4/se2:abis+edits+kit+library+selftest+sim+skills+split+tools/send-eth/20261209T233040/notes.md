Notes for the app writer — plain ETH send, any network. Everything below was checked with tools (library + simulate); there are no protocol contracts involved.

## Contracts used

**None.** A plain ETH send is a value transfer, not a contract call. The only addresses the app touches are:

- **The wallet's own address** — from wagmi `useAccount()`. The wallet is a Safe smart account; it is the sender. Do not hardcode anything.
- **The recipient address** — typed by the user. Validate it.

The test wallet starts with **10 ETH** on the test network.

## Functions

### Reads
- **Balance:** no contract call. Use wagmi's account balance (e.g. `useBalance()` from `~~/hooks/scaffold-eth`, or `useReadContract` is not needed — the SE2 `useBalance({ address, chainId })` hook wraps `getBalance`). Unit: **wei**, display in ETH (÷ 10¹⁸). The element with `data-test="balance"` must contain the number first, e.g. `"9 ETH"` or `"10 ETH"`.
- **Recipient validation:** `isAddress` from viem (pure check, no chain read). Do NOT try to resolve ENS or probe the address on chain — unnecessary.

### Writes
- **Send ETH:** a plain transfer with `value` set and no `data`. In Safe Apps / wagmi: `sendTransaction({ to, value })` — one wallet request. No approve step exists for native ETH (there is no ERC-20 involved; `approve` is meaningless here).

## User action: Send

1. Read the recipient from the `to` input; validate with `isAddress` (must be 42 chars, checksum-correct or all-lowercase is fine — viem's `isAddress(addr, { strict: false })` is safest).
2. Read the amount from the `amount` input. **Never use `parseFloat`/`Number` on chain values.** Parse the typed string into wei with integer math or `parseEther` from viem (it rejects bad strings — wrap in try/catch and show an error instead of sending).
3. Pre-checks before enabling/submitting Send:
   - address valid, amount > 0, amount parses,
   - `weiValue + gasBuffer ≤ balance` (show "Not enough ETH for this amount + gas" if the typed amount equals the full balance),
   - recipient is not the wallet's own address (allowed by chain but flag nothing; just don't error on it — optional).
4. One wallet request: plain transfer of `weiValue` to the recipient.
5. On success: wait for the receipt (`await publicClient.waitForTransactionReceipt` or wagmi's success event), then show success in `data-test="result"` (include e.g. "Sent X ETH" and/or the hash) and invalidate the balance query so `balance` refreshes.
6. On reject/failure: short error in `data-test="result"`, keep inputs so the user can retry.

## Verified in simulate

- Plain ETH transfer of 1 ETH from the test wallet: **works** (wallet −1 ETH). The app sends exactly this shape of call: `{ to: <typed address>, value: <wei bigint> }`.
- Nothing else to simulate — there is no approve and no token swap. The recipient ends up with the ETH.

## Traps

- **No approval flow.** This task is native ETH only; do not add an ERC-20 approve step or WETH wrap (the library's Railgun/WETH notes are unrelated to this task).
- **Floating point:** `Number("1.5") * 1e18` is unsafe. Use viem `parseEther` in a try/catch, or string math, so amounts never touch floats.
- **Gas on top of the amount:** the Safe pays gas too. If the user types their whole balance, the tx would fail — disable Send or show an error in that case (rule 6).
- **Cancellation:** Safe Apps rejections (user declines in the wallet) come as a promise rejection / revert on send; catch it, show a short message in `result`, don't leave a loading spinner stuck.
- **Address casing:** user-pasted addresses may be non-checksummed; use `isAddress(x, { strict: false })` or normalize with `getAddress` after a loose check.
- `data-test="result"` must be present in both the success and error states (tests read it for either); `data-test="balance"` element holds the number first, e.g. `"10 ETH"`.
- The network is whatever wagmi reports (`useAccount().chainId`); don't assume Base.
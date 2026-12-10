# Notes for the Send-ETH app

## Contracts
None. The only on-chain thing the app does is a **plain ETH transfer** from the Safe wallet to a user-supplied address. No token approvals, no contract calls, no addresses to hard-code (the recipient comes from the input).

## Reads
- **Wallet balance**: no chain reads needed — use wagmi's `useAccount()` for the address and `useBalance({ address })` for the balance. `useBalance` returns `{ formatted, value, decimals }`; `value` is wei (BigInt), `decimals` is 18. Verified indirectly: the test wallet starts with **10 ETH** (plain transfer of 0.001 ETH from it succeeded, -0.001 ETH).
- Do NOT use `balanceOf` — it fails on an EOA-style address ("returned no data"). That read is only for tokens; ETH balance must come from `getBalance`/`useBalance`.

## Transaction (the one the app sends)
One wallet request per Send click:
- A single native-ETH transfer call: `{ to: recipient, value: parseEther(amount) }` with `data: "0x"`. Via wagmi: `useSendTransaction()` → `sendTransaction({ to, value })`, or the Scaffold-ETH hook `useSendTransaction` / `useScaffoldContractWrite`-style helper if available; simplest is wagmi's `useSendTransaction`.
- **Verified in simulate**: plain 0.001 ETH transfer from the wallet → works, wallet -0.001 ETH.
- No approve step is needed and must not be added.

## User flow (one action)
1. User types a recipient address in the `to` input and an amount in whole coins in the `amount` input.
2. Validation before enabling `send`:
   - address parses (`isAddress`, viem) and is not the wallet's own address (send-to-self is allowed but pointless; not an error),
   - `parseEther(amount)` succeeds (amount matches a decimal-only pattern, e.g. `/^\d*\.?\d*$/`, more than 0),
   - wei value > 0,
   - wei value + a gas allowance ≤ balance (the simulate transfer of 0.001 ETH worked out of 10 ETH with no gas errors reported; keep it simple: compare amount ≤ formatted balance, ideally with a small buffer).
3. Click **Send** → one `sendTransaction`. On success, wait for the receipt (`useWaitForTransaction`), show success in `result`, and the balance refreshes automatically via react-query (invalidate `getBalance` if you want to force it).
4. On revert/user rejection → short error in `result`, inputs stay.

## data-test names
`balance` (element whose first text is the number, e.g. "10 ETH"), `to`, `amount`, `send`, `result`.

## Traps found
- `balanceOf` on the wallet address reverts with empty data — never use it for ETH.
- Wallet is a Safe contract account; use `useAccount().address` from wagmi, never `window.ethereum`.
- `parseEther` throws on bad input — validate with a regex first so the button can stay disabled.
- "Any network": take chainId/decimals from wagmi (`useBalance` decimals is 18 for ETH on every chain); don't hard-code.
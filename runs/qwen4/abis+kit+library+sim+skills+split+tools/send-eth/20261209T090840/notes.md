Notes for the app writer — Send ETH from the wallet

**Contracts used: none.** The whole app is one native ETH transfer; there is no token contract, no approve, no registry. The only addresses involved are the Safe wallet itself and the user-typed recipient.

**What the app reads**
- Wallet ETH balance: `getBalance` from wagmi (the wallet's Safe Apps provider supplies the transport — never a public RPC). Returns `bigint` wei. The test wallet starts with 10 ETH (confirmed by simulate). Display it as ETH (18 decimals); format from wei with string math or viem's `formatEther` on the bigint — do not route the user-typed amount through floats.
- Chain id / wallet address come from the Safe Apps SDK (`getChainInfo`, `safeInfo`), which the provider wiring in `main.tsx` already exposes to wagmi.

**What the app sends (one action = one transaction, verified in simulate)**
1. A plain ETH transfer: `to: <recipient>`, `value: <wei as bigint>`, no data, no contract call. Simulated: a 1 ETH transfer from the test wallet to `0x1111…1111` — **works**, wallet changed by −1 ETH. In wagmi/Safe Apps terms this is `sendTransaction({ to, value })`, or `safeAppsSdk.tx.sendTransactions([{ to, value }])` — a single transaction, no batch needed since it is one call.

**Pre-send checks (do these before enabling Send)**
- Recipient is a valid address (`isAddress` from viem). Do not accept an address without 0x/40 hex.
- Recipient is not the wallet's own address (optional but safe).
- Amount parses from the typed string with exact integer math: split on ".", validate 1–18 decimals, `wei = whole * 10n**18n + frac padded to 18`. Reject empty, ≤0, more than 18 decimals, non-numeric.
- Amount in wei ≤ current balance (and ideally leaves headroom for gas — on Base gas is negligible, so ≤ balance is enough; if a user sends the full balance the tx may fail for gas, so require amount < balance or show that risk).
- Otherwise: disabled Send button plus a short error message; no transaction is sent.

**After the transaction lands**
- On success: show a short "Sent X ETH to 0x…" in `data-test="result"` and refetch the balance (invalidate the wagmi balance query) — the balance must drop.
- On user cancel / wallet refusal: show a short error in `data-test="result"`, keep the form filled and usable. Do not clear inputs on error.

**Traps**
- No token approvals anywhere — never write an `approve` call; this is native ETH only.
- Do not use a public RPC: balance must come through the wallet's provider, which `main.tsx` already wires up.
- Never parse amounts with `parseFloat`/`Number`; keep wei as `bigint`.
- The recipient is arbitrary ("any network"), so validate the address but do not checksum-compare it against anything on chain.

Test names to place: `balance` (element whose text starts with the number, e.g. "10 ETH"), `to` (address input), `amount` (ETH amount input), `send` (Send button), `result` (success/error line).
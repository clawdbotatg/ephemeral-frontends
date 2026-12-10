All checks done. Notes for the app writer:

## Notes: batch USDC payments on Base

### Contracts
- **USDC (Base)**: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` — read from it live: `symbol()` = `"USDC"`, `decimals()` = `6`. This is the only contract the app touches. No approvals needed (the wallet holds the USDC and sends it directly).

### Reads
- `function balanceOf(address) view returns (uint256)` on USDC, arg = wallet address from `useAccount()`. Returns 6-decimal integer (e.g. `5000000` = 5 USDC). Display as `Number(bal) / 1e6`.
- Optionally `symbol()`/`decimals()` to confirm, but values above are checked.

### Writes (each a separate call to the wallet; the "send" button = one request that carries all rows)
- `function transfer(address to, uint256 amount) returns (bool)` — `amount` is in 6-decimal units (wei-like). One transaction per row, all bundled in the single Safe request (the SDK/wallet batch sends transactions in one user approval).

### Verified flow in `simulate` (in this exact order)
Wallet given 5 USDC, then three calls sent in one go:
1. `transfer(WALLET, 1000000)` → works (transfer to own address, no-op)
2. `transfer(0x000102030405060708090a0b0c0d0e0f10111213, 250000)` → works
3. `transfer(0x000102030405060708090a0b0c0d0e0f10111213, 750000)` → works

Afterwards: recipient `balanceOf` = `1000000` (1 USDC = 0.25 + 0.75), wallet `balanceOf` = `4000000`. So the batch executes in order and funds move exactly. The app should send the row transfers as an array of `{ to, data }` (encode `transfer(to, amount)` with `encodeFunctionData`) in ONE wallet request, not one request per row.

### Amount handling
- User types whole coins like "1.5". Convert with `parseUnits(input, 6)` from viem (string → bigint, never `Number()`/`toFixed`). Display balance: `formatUnits(bal, 6)`.
- Total (`data-test="total"`): sum of parsed bigints, formatted back with `formatUnits(sum, 6)` + " USDC".

### Validation before enabling `send`
- Every row: address matches `/^0x[0-9a-fA-F]{40}$/` (use viem `isAddress`), amount parses as a positive bigint > 0, no empty rows with a half-filled state.
- Sum of all row amounts ≤ wallet USDC balance; if not, disable `send` and show a short error.
- Disable `send` while a transaction is pending or if the result would revert (insufficient balance).

### UI
- One row starts; `data-test="add"` adds a row; inputs `data-test="to-N"` / `data-test="amount-N"` (0-based). `data-test="wallet-balance"` holds the number first, e.g. `"5 USDC"`. `data-test="result"` shows "Sent 3 payments (2.5 USDC)" on success or the error message.
- After the batch lands, refetch `balanceOf` (invalidate wagmi query) so wallet-balance and remaining totals refresh.

### Traps
- USDC has 6 decimals, not 18 — mixing them up sends 10^12× too much.
- Base USDC did not revert the self-transfer (to the wallet itself); harmless, but avoid generating empty/zero rows.
- On user rejection (Safe Apps SDK throws / receipt null), show the rejection message in `result` and keep the form as-is.
- Wallet address comes from `useAccount()` only; there is no MetaMask.
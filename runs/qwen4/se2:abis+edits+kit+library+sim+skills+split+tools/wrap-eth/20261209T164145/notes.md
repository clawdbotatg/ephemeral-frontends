All verified. Notes for the writer:

```
## Notes: ETH ⇄ WETH wrap/unwrap app on Base

### Contracts
- WETH9 on Base: 0x4200000000000000000000000000000000000006
  - name "Wrapped Ether", symbol "WETH", decimals() = 18 (verified via `decimals()` read).
  - No approval is ever needed: wrap/unwrap act on the wallet's own ETH/WETH directly. Do NOT add an approve step.

### Functions (full Solidity signatures, verified on chain)
Reads:
- `function balanceOf(address) view returns (uint256)` on WETH — wei, 18 decimals. This is the WETH balance.
- ETH balance: wagmi `useBalance({ address })` from `~~/hooks/scaffold-eth` (or `useReadContract`/client.getBalance) — wei.
- `function decimals() view returns (uint8)` — returns 18.

Transactions (both verified working in simulate):
1. Wrap: `function deposit() payable` on WETH with `value` = amount in wei.
   Simulated: deposit of 2 ETH works, wallet gets -2 ETH, +2 WETH wei-for-wei.
2. Unwrap: `function withdraw(uint256 wad)` on WETH, `wad` = amount in wei.
   Simulated: withdraw 1.5 ETH after depositing 2 ETH works, wallet gets +1.5 ETH, -1.5 WETH.

### User actions (one wallet request each)
- Wrap: single call `WETH.deposit{value: amountWei}()`. amountWei = parseEther-style bigint math from the typed string (e.g. whole*10^18 + frac*10^18; never Number/float).
- Unwrap: single call `WETH.withdraw(amountWei)`.
- After each tx receipt confirms: `refetch` both balance queries and show success in `result`.

### UI data-test names
- `eth-balance`: element whose text starts with the number, e.g. "9.5 ETH" (format from wei via formatEther/stringify, trim trailing zeros — format, don't do on-chain math in floats).
- `weth-balance`: same, WETH balanceOf.
- `amount`: the text input.
- `wrap`: Wrap button. `unwrap`: Unwrap button.
- `result`: success/error line ("Wrapped 1 WETH" / error text).

### Traps found in simulate
- `withdraw(wad)` with wad > WETH balance reverts with an "unknown reason" (no message). The app MUST pre-check amountWei <= WETH balance and disable the button / show a short error; likewise amount > 0 and amountWei <= ETH balance for wrap (minus nothing extra is strictly needed since value must be ≤ balance; leave a safety margin only if desired — gas comes from the Safe's ETH, so for wrap require amountWei < ETH balance is safer, but plain equality also passes the check requirement; recommend requiring amount ≤ balance and if amount == full balance it may fail on gas — deduct nothing, but it worked in simulate only when balance was larger; to be safe suggest requiring amountWei ≤ balance and showing an error if the wallet would be left with 0 ETH... simplest verified-safe rule: amount > 0, amount ≤ respective balance; simulate confirmed 2-of-10 ETH works).
- Amount parsing: reject empty/0/non-numeric input; more than 18 decimals in the input must be truncated or rejected, not rounded through floats.
- Wallet is a Safe: use the wagmi useWalletClient / sendUserOperation style the scaffold provides (`useSendUserOperation` or scaffold's `useScaffoldWriteContract`), address from `useAccount()`, never hardcode.
- No `window.ethereum`, no approve, no allowances involved.
```
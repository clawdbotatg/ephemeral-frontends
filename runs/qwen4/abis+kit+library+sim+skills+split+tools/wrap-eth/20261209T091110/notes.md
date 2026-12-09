Notes for the app writer — Wrap/Unwrap ETH↔WETH on Base.

**Contracts**
- WETH9 on Base (chain id 8453): `0x4200000000000000000000000000000000000006` — confirmed via `abi`; it is the standard WETH9 (name `WETH9`, `decimals()` = 18, same as ETH). No proxy, no other addresses needed.

**Reads (via the wallet's Safe Apps SDK client / wagmi with its transport)**
- ETH balance: `walletClient.getBalance({ address })` — wei. (Plain client call, no contract.)
- WETH balance: `WETH.balanceOf(address)` → `function balanceOf(address) view returns (uint256)` — 18 decimals, wei.
- Both verified against the live chain; the test wallet starts with 10 ETH and 0 WETH.

**Transactions (single calls each; no approve needed for wrap or unwrap)**
- Wrap: `function deposit() payable` on WETH, send ETH as `value` (wei). Verified: 1.5 ETH in → `balanceOf` grew exactly 1500000000000000000, wallet −1.5 ETH.
- Unwrap: `function withdraw(uint256 wad)` on WETH — `wad` in wei. Verified: withdrew 1000000000000000000 wei after a deposit, worked, wallet ended +1 ETH net.
- Batching: deposit + withdraw in one batch also worked (1.5 wrapped, 1.0 unwrapped, net −0.5 ETH, remaining WETH 0.5). Not required by the task, but the SDK `txs` array accepts both if you ever want one signature.

**User actions**
- Wrap: one tx → `WETH.deposit()` with value = parsed amount in wei.
- Unwrap: one tx → `WETH.withdraw(amountWei)`.
- After each: invalidate/refetch the ETH balance and WETH balance queries and show success in `result`.

**Traps / implementation notes**
- Amount parsing: input is a decimal string like "1.5"; convert with bigint math only — split on ".", `whole * 10^18 + frac padded to 18 digits`. Never `Number(amount) * 1e18`. Reject empty, non-numeric, more than 18 decimals, zero.
- Wrap guard: `amountWei` must be ≤ ETH balance. Consider reserving nothing extra — `deposit` uses exactly the sent value, so checking ≤ balance is sufficient.
- Unwrap guard: `amountWei` must be ≤ WETH balance (read `balanceOf` before sending; disable button or show error if not).
- The wallet address and chain id come from the Safe Apps SDK (`safeAppsSdk.getSafeInfo()`), not from an injected provider. Wire wagmi's transport to the Safe Apps provider/SDK client only.
- No approvals anywhere — do not add any.
- `data-test` attributes: `eth-balance`, `weth-balance`, `amount` (input), `wrap` (button), `unwrap` (button), `result` (success/error text). Balance elements should start with the number (e.g. "1.5 ETH").
- On revert/cancel: catch the send error and put a short message in `result`; leave the UI usable.
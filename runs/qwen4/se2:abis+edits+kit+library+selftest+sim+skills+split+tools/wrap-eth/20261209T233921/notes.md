Notes verified. Both operations simulated successfully from the test wallet.

## Notes for the app writer

### Contracts

- **WETH9 (Base)**: `0x4200000000000000000000000000000000000006` — verified, name `WETH9`, symbol `WETH`, **18 decimals** (same decimals as ETH, so no unit conversion between them). This is the canonical WETH from the library; the `find` results for "WETH" are decoys — do not use them.

### Functions (from the verified ABI)

Reads (wagmi `useReadContract`, no wallet approval needed):
- `function balanceOf(address) view returns (uint256)` on WETH — WETH balance, **wei (18 dp)**, for the wallet address from `useAccount()`.
- `function decimals() view returns (uint8)` → 18 (optional).
- ETH balance: `useAccount()` address → wagmi balance hook (viem `getBalance`, wei).

Sends (one wallet request per action):
- **Wrap**: `function deposit() payable` on WETH — the amount to wrap is the **call value** (wei), no data argument. Send with `value = parseEther(amount)` / `parseUnits(amount, 18)` from the typed string. No approval needed; WETH credits the msg.sender with the ETH received.
- **Unwrap**: `function withdraw(uint256 wad)` on WETH — `wad` in **wei**. No approval needed; sends ETH back to msg.sender.

### Simulated flows (both confirmed working on a chain copy)

1. `deposit()` with value `1000000000000000000` (1 ETH) → works.
2. `withdraw(500000000000000000)` (0.5 WETH) → works; wallet ends with 0.5 WETH and its ETH reduced by 0.5 ETH. Net change over the two calls: -0.5 ETH, exactly the withdraw.

### UI behavior

- `eth-balance`: ETH balance from wagmi (format with 18 decimals; formatUnits is display-only, never for going on chain).
- `weth-balance`: `balanceOf(wallet)` on WETH, 18 decimals.
- `amount`: text input, whole/decimal string like "1.5". Parse with `parseUnits(amount, 18)` in a try/catch; never `parseFloat` for the on-chain value.
- `wrap` button: disabled unless the parsed amount > 0, is valid, and ≤ ETH balance minus a small gas buffer (e.g. require `amount < balance`; suggest keeping some ETH for gas — the tx must leave some ETH for gas, so require the amount to be strictly less than the full balance, or subtract ~0.001 ETH). On success (wait for receipt), show success in `result` and refetch both balances (invalidate wagmi queries).
- `unwrap` button: disabled unless parsed amount > 0 and ≤ WETH balance (also must be ≤ ETH balance? no — withdraw returns ETH, so only WETH balance and gas matter; WETH balance is enough). Same success/refresh flow.
- `result`: success message ("Wrapped 1.5 ETH" / "Unwrapped 1.5 WETH") or short error.

### Traps

- The wallet is a Safe smart account, not an EOA — wagmi is pre-connected; no connect UI, no `window.ethereum`.
- WETH has 18 decimals, same as ETH — do not divide/multiply by 1e6 anywhere.
- `deposit()` takes the amount only as call value; passing an amount as an argument is impossible.
- For wrap, subtract a gas reserve from the max amount or the tx may revert for insufficient ETH (gas is paid in ETH from the same balance).
- No approvals are involved at all — never add an approve call; one action = one tx (either `deposit()` or `withdraw()`), which fits the one-request-per-action rule.
- Use the wallet address from `useAccount()`, not a hardcoded one.
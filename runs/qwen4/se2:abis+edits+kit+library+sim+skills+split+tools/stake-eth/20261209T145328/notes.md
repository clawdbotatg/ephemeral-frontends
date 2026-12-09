## Notes for the app writer: Lido ETH → wstETH staking (Ethereum mainnet)

**Contracts**
- wstETH: `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0` — the wrapping token (18 decimals). Staking = plain ETH transfer to this address; it stakes with Lido and mints wstETH to the sender in the same call. No approval needed, no second transaction.

**Functions (all verified by reading the live chain)**
- `function stEthPerToken() view returns (uint256)` — ETH per 1 wstETH, 18 decimals. Currently `1251473454955466183` (= 1.25147 ETH per wstETH). Use this for `data-test="rate"`: display as e.g. "1.2515 ETH", with the number first. Do NOT compute it as 1/balance ratio; read it.
- `function getWstETHByStETH(uint256 _stETHAmount) view returns (uint256)` — input ETH in wei (18 dec), output wstETH in wei (18 dec). Checked: 1 ETH → 799058099107331930 (0.799058 wstETH). Use this for `data-test="receive"` as the user types (it changes the rate slightly, since wstETH accrues continuously). Note the argument is named `_stETHAmount` but it takes plain ETH amounts here.
- `function balanceOf(address) view returns (uint256)` on wstETH — for `data-test="wsteth-balance"`.
- `function decimals() view returns (uint8)` = 18.
- ETH balance: wagmi `useBalance()` / wallet's native ETH, 18 decimals → `data-test="eth-balance"`.

**User action: Stake (one request to the wallet, one transaction)**
1. Send a plain ETH transfer: `to: 0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0`, `value: amountInWei`, `data: "0x"`. Simulated and works: 1 ETH in → wallet lost 1 ETH, gained 0.79905809910733193 wstETH, `balanceOf` confirmed 799058099107331930.
   - With wagmi/Safe use `sendTransaction` or `useSendTransaction` with `{ to, value }` and no data; or `useSendCalls` is unnecessary. No approve call anywhere.

**Parsing amounts (no floats on chain)**
- Parse the typed string manually or with `parseEther`-style integer math: split on ".", validate digits only. `parseUnits(str, 18)` is fine (integer-based), `Number(str)` is not.
- Amount must be > 0, ≤ ETH balance, and ≤ balance − safety only if you want gas headroom; the wallet (Safe) covers gas, but check `amountWei < ethBalance` or the tx will fail. Keep the Stake button disabled otherwise with a short error.
- Preview wstETH: call `getWstETHByStETH(amountWei)` via wagmi query keyed on amountWei (refetch is fine, it's a read); format result with 18 decimals, show maybe 6 decimals.

**Traps**
- Do NOT call Lido's `StakingETH.submit` — that yields stETH (growing balance), not wstETH. The plain transfer to the wstETH contract is the only mint path for wstETH.
- No ERC-20 approval exists in this flow; adding one would be wrong.
- After the tx lands, refetch: ETH balance, wstETH balance, rate (it moves continuously).
- On rejection/failure, show a short error in the `result` element and keep the app usable (wagmi throws on user rejection — catch it).

**Test ids**: `eth-balance`, `wsteth-balance`, `rate`, `amount` (input), `receive`, `stake` (button), `result`.
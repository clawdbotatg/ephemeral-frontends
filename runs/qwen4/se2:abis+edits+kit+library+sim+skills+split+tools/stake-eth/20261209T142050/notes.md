Notes for the app writer:

**Contract**
- wstETH: `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0` (Ethereum mainnet, 18 decimals).

**Reads (all verified on chain)**
- Wallet ETH: wagmi `useAccount().address` + native balance (viem).
- wstETH balance: `function balanceOf(address) view returns (uint256)` on wstETH — 18 decimals.
- Rate (ETH per 1 wstETH): `function stEthPerToken() view returns (uint256)` — 18 decimals. Live value: `1251473454955466183` ≈ 1.2515 ETH.
- Preview of wstETH for a typed ETH amount: `function getWstETHByStETH(uint256 _stETHAmount) view returns (uint256)` — input and output both 18 decimals. Live check: 1 ETH → `799058099107331930` (≈0.799 wstETH).

**The one transaction (simulated, works)**
- Stake = a **plain ETH transfer** (value only, `data: "0x"`) to the wstETH contract. No approve, no Lido `submit`. The contract stakes with Lido and mints wstETH to the sender in the same call.
- Simulate result with 1 ETH sent to `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0`: wallet −1 ETH, +0.79905809910733193 wstETH. Exactly as expected.
- In wagmi: `useSendTransaction` / wallet client `sendTransaction({ to: WSTETH, value })` — no `data`. One wallet request per Stake click. No approval needed, so rule 4 is trivially satisfied.

**UI flow**
- Amount input in whole ETH ("1.5"), string state only. Convert on chain math with `parseEther(amount)` (bigint), never `Number`.
- `receive`: call `getWstETHByStETH(parseEther(amount))` when the amount is valid; format with `formatEther` and ~6 decimals.
- Stake enabled only when: amount parses to a positive bigint (regex `^\d+(\.\d+)?$`, not empty, not "0"), and ETH balance ≥ amount. Show a short error otherwise (e.g. "Enter an amount", "Not enough ETH").
- On receipt: show success in `result`, and refetch ETH balance, wstETH balance, rate, and preview (invalidate queries / `refetch`).

**Traps**
- Do NOT call Lido's `submit` (`0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84`) — it mints stETH, not wstETH. Use the plain transfer.
- The `reads` failure in simulate ("an argument of type address is missing") was only the tool call missing the argument; `balanceOf` itself is standard ERC-20.
- Rate and preview are per-block-changing; refetch after the transaction.
- Test names: `eth-balance`, `wsteth-balance`, `rate`, `amount` (input), `receive`, `stake` (button), `result`. Number elements must hold the number first.
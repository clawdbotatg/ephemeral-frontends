## Notes for the app writer

**Contracts (Ethereum mainnet, chain 1):**
- **RocketDepositPool (v4, the one that works):** `0xce15294273cfb9d9b628f4d61636623decdf4fdc` — accepts raw ETH, mints rETH directly to sender. Three other RocketDepositPool contracts exist (`0xdd3f50…`, `0x2cac91…`, `0x4d05e3…`); all three revert with "Invalid or outdated contract". Do not use them. `0xd95c1b…` is RocketDepositPoolQueue (read-only view functions only).
- **rETH token:** `0xae78736Cd615f374D3085123A210448E74Fc6393` — 18 decimals, ERC-20. `getEthValue` exists here (NOT at `0xae7ab9…`, which reverted with NON_EMPTY_DATA).

**Reads (all verified):**
- `function getEthValue(uint256) view returns (uint256)` on rETH — ETH value (18 dec) of an rETH amount. Checked: `getEthValue(1e18)` = 1177398086367897581, so 1 rETH ≈ 1.1774 ETH. **Rate display (ETH per 1 rETH):** `getEthValue(10n**18n)`, show `Number(r) / 1e18` (e.g. "1.1774 ETH per rETH").
- `function balanceOf(address) view returns (uint256)` on rETH — wallet's rETH, 18 dec. `eth-balance` = `walletGetBalance()` from wagmi (wei).
- `function getMaximumDepositAmount() view returns (uint256)` on the pool — currently ~6.02e24 wei (huge, but cap anyway).
- `function version() view returns (uint8)` on pool returns 4 (sanity check only, optional).

**Writes (simulated, worked):**
1. `pool.deposit()` — signature `function deposit() payable returns (uint256)`, no args, `value` = whole wei amount, no approval needed. Simulate: 1 ETH deposit → wallet −1 ETH, +0.84890574528052157 rETH, tx returns the rETH amount. One transaction total, one wallet request.

**Preview (`receive`):** rETH = `amountWei * 10n**18n / ethValuePerReth` (bigint; `getEthValue(1e18)`). Note the actual minted amount may differ by ~0.05% (rate grows per second) — that's fine, it's a preview. Parse typed string with `parseEther`/manual bigint parsing (split on ".", never `Number(amount)` or `parseFloat`).

**UI/behavior:**
- `eth-balance`, `reth-balance`, `rate`, `amount` (input), `receive`, `stake` (button), `result`.
- Disable `stake` when: amount empty/≤0, unparsable, amountWei > wallet ETH (leave nothing required for gas beyond wallet's own buffer — just check ≤ balance), amountWei > `getMaximumDepositAmount()`, or tx pending. Show short error otherwise.
- On success: show "Staked X ETH, received Y rETH" (prefer the pool's returned uint256, format with `formatEther`), then `refetch()` all queries (balances + rate) so numbers refresh.
- On revert/cancel: short error in `result`, keep everything usable.

**Traps:**
- No approve step — deposit takes ETH as `msg.value`.
- Do not use the other RocketDepositPool addresses (all revert).
- rETH decimals = 18, same as ETH.
- `getEthValue` is only on `0xae78…Fc6393`; the address `0xae7ab965…` reverts.
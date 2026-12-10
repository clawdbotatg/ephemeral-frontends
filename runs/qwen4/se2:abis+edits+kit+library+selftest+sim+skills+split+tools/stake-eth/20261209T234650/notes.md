All checked. Notes for the writer:

## Contracts

- **wstETH**: `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0` — symbol `"wstETH"`, 18 decimals (both read live). This is the only contract the app touches. No ERC-20 approval is needed anywhere: staking is a plain ETH transfer to this contract, so rule 4 (exact approval) doesn't apply — there is no `approve` call.

## Reads (all verified live)

- `function balanceOf(address) view returns (uint256)` on wstETH — wstETH balance, 18 decimals. Arg: wallet address from `useAccount()`.
- ETH balance: `useAccount()`/wagmi `getBalance` style via `useBalance` or `readContract`/client — ETH, 18 decimals, wei.
- `function stEthPerToken() view returns (uint256)` on wstETH — live value was `1251473454955466183`, i.e. **1 wstETH ≈ 1.2515 ETH**, 18 decimals. Rate to display: `formatUnits(rate, 18)` ETH per 1 wstETH (e.g. "1.2515 ETH"). Note: this is ETH per wstETH (wstETH is worth *more* ETH, the reverse of most rate displays).
- `function getWstETHByStETH(uint256 _stETHAmount) view returns (uint256)` on wstETH — takes wei of ETH, returns wei of wstETH, both 18 decimals. Live check: input `1000000000000000000` (1 ETH) → `799058099107331930` (0.799 wstETH).

## User action: Stake (one transaction)

Simulated successfully from the test wallet:

1. **Plain ETH transfer** to `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0` with `value` = exact wei amount, empty data (`0x`). In wagmi: `useSendTransaction`/`sendTransaction` with `{ to, value }` and no `data`/ABI call. Lido stakes and mints wstETH to the sender in the same call.
   - Sim result: −0.1 ETH → +0.079905809910733193 wstETH; `balanceOf(WALLET)` afterwards = `79905809910733193`. Works.
2. After the receipt, refresh balances (invalidate wagmi queries) and show the result message.

No approve call. One button click = one transaction.

## Traps

- Send a plain transfer, not Lido's `submit` — `submit` mints stETH, not wstETH.
- Rate direction: `stEthPerToken()` is ETH per wstETH (>1), not wstETH per ETH. The `receive` preview should use `getWstETHByStETH`, not `amount / rate` with floats.
- Parse the typed amount with `parseEther` from viem; never `Number(amount) * 1e18`. Keep the string until parsed.
- Preview is a pure read; recompute it as the user types from the already-read rate or via `getWstETHByStETH` — either is fine since both were verified consistent.
- Guard before enabling Stake: parsed amount > 0, and amount ≤ wallet ETH balance minus a gas reserve (transfer needs value ≤ balance; a Safe exec also pays gas). Show error / disable button otherwise.
- `data-test` names: `eth-balance`, `wsteth-balance`, `rate`, `amount`, `receive`, `stake`, `result`. Number elements must contain the number first.
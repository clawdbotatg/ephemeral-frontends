All verified on chain and in simulate.

## Notes for the app writer

**Contract (the only one the app needs)**
- wstETH: `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0` — the wrapped stETH token, 18 decimals. Staking goes directly to this contract.

**Reads (wagmi `readContract` on the wstETH address)**
1. `function balanceOf(address) view returns (uint256)` with the wallet address → wstETH balance, **18 decimals** (confirmed `decimals()` = 18).
2. `function stEthPerToken() view returns (uint256)` → ETH per 1 wstETH, **18 decimals**. Live value read: `1251473454955466183` ≈ 1.2515 ETH per wstETH. The `rate` display = this value ÷ 1e18 (format to ~4 decimals, e.g. "1.2515 ETH").
3. `function getWstETHByStETH(uint256 stETHAmount) view returns (uint256)` → wstETH (18 dec) the given wei of ETH mints. Checked live: 1e18 wei → `799058099107331930` (≈0.799 wstETH). Can be used for the `receive` preview, or compute locally as `amountWei * 1e18 / stEthPerToken` — the contract function is exact and preferred, but note it's a round trip per keystroke; a local bigint computation with the already-read rate is fine and avoids spamming reads. Either is correct.

**ETH balance**: `useAccount().address` + `viem` `getBalance` via wagmi (`useBalance`) — the Safe is an EOA-like address holding plain ETH.

**The transaction (one call, one wallet request — no approval needed)**
- Send ETH with a **plain transfer, empty data** (`data: "0x"`, value = the wei amount) directly to the wstETH contract address. It stakes with Lido and mints wstETH to the sender in the same call.
- Verified in simulate: 1 ETH sent this way → −1 ETH, +0.79905809910733193 wstETH, `balanceOf(WALLET)` = `799058099107331930`. ✅
- In wagmi this is `useSendTransaction`/`sendTransaction` with `{ to: 0x7f39…Ca0, value: amountWei }` and no `data`/`abi`. There is no approve step; do not send any other transaction.

**Parsing the typed amount**
- The input is whole ETH ("1.5"). Use `parseEther` from viem (`parseEther("1.5")` → `1500000000000000000n`). Never multiply by 1e18 with `Number()`. Reject empty/invalid input.

**Guards before enabling the Stake button**
- Amount parses to > 0.
- Wallet ETH balance ≥ amount (leave headroom if you like, but gas is trivial; balance check alone is the rule).
- Otherwise show a short message and disable.

**After the tx**
- Wait for the receipt (`wait-for-transaction` or refetch), then show success in the `result` element and refetch ETH balance, wstETH balance, and rate. On user rejection / revert, show a short error in `result` and keep the page usable.

**Traps found**
- Do **not** call Lido's `submit` — that mints stETH, not wstETH. Only the plain-ETH-transfer route mints wstETH.
- Rate and both balances are 18-decimals; `getWstETHByStETH` takes and returns wei.
- One wstETH is worth ~1.25 ETH, so the wstETH received is always less than the ETH typed — don't let the UI look like it's 1:1.

**Test names mapping**: `eth-balance` (ETH), `wsteth-balance` (wstETH), `rate` (ETH per 1 wstETH), `amount` (input), `receive` (previewed wstETH), `stake` (button), `result` (success/error text).
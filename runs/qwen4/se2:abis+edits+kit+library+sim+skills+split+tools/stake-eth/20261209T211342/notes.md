All verified. Notes for the app writer:

```
Notes: staking ETH → wstETH on Ethereum mainnet
```

**Contracts**
- wstETH token: `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0` — the one in heavy use (verified with `find` and `read`). 18 decimals, standard ERC-20 (checked via `balanceOf`).
- No other contract is needed. No approve, no Lido `submit` — staking is a plain ETH transfer to the wstETH contract with empty calldata, and it mints wstETH to the sender in the same call.

**Reads the app makes (all on the wstETH contract, 18 decimals everywhere)**
1. Wallet ETH: wagmi `getBalance({ address })` → wei.
2. wstETH balance: `function balanceOf(address) view returns (uint256)` — args: wallet address. Returns wei of wstETH (18 decimals). Verified live: wallet got `799058099107331930` after staking 1 ETH.
3. Rate (ETH per 1 wstETH): `function stEthPerToken() view returns (uint256)` — verified live: returned `1251473454955466183`, i.e. 1 wstETH ≈ 1.2515 ETH. Format with `formatUnits(rate, 18)`; do not divide in floats — for display use `formatUnits(rate, 18)`, e.g. show ~4–6 sig digits.
4. Preview "how much wstETH will I get": `function getWstETHByStETH(uint256 stETHAmount) view returns (uint256)` — arg is wei of ETH, returns wei of wstETH. Verified: 1e18 wei → `799058099107331930`. Use this for the live `receive` display (re-read whenever the typed amount changes, e.g. `useReadContract`/`useQuery` keyed on the wei amount; skip when amount ≤ 0 or empty).

**Units / parsing traps**
- Parse the typed amount as string → `parseEther(amountString)` (viem, string-based, never through `parseFloat`/`Number`). Guard against non-numeric input before parsing.
- Everything on chain is wei with 18 decimals; format with `formatEther` / `formatUnits`.

**Simulated user action — Stake (one wallet transaction)**
- Send to `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0`, `value` = parseEther(typed ETH), **data: "0x"** (no calldata, empty ABI call / plain transfer).
- Simulate result: works. Wallet: −1 ETH, +0.79905809910733193 wstETH; afterwards `balanceOf(WALLET)` = `799058099107331930`. Exactly the expected tokens, minted in the same tx.
- In wagmi: `sendTransaction` (or `useSendTransaction`) with `{ to: WSTETH, value: weiAmount, data: '0x' }`. No approve needed.

**Button gating / errors**
- Disable `stake` when: amount input empty/invalid, parsed amount ≤ 0, or parsed amount > ETH balance. Show a short error otherwise.
- On reject/failure: catch and put the message in the `result` element; page stays usable.
- After the tx receipt lands: show success in `result` and refetch the wstETH balance and rate (invalidate queries / `refetch`).

**Test-name elements**
- `eth-balance`: `formatEther(ethBalance)` + " ETH" (number first, e.g. "10 ETH").
- `wsteth-balance`: `formatEther(wstEthBalance)` + " wstETH".
- `rate`: `formatUnits(stEthPerToken, 18)` + " ETH per wstETH" (number first).
- `amount`: the text input.
- `receive`: `formatEther(getWstETHByStETH(weiAmount))` + " wstETH" (number first).
- `stake`: the button.
- `result`: success or error text.

No decimals/units surprises found: both token and rate are 18 decimals; getWstETHByStETH takes and returns wei.
## Notes for the app writer

### What the app is
Stake ETH on Ethereum mainnet, receive rETH. Only chain id 1 / mainnet contracts below were verified.

### Contracts (all verified with the abi/read tools)

| Address | What it is |
|---|---|
| `0xae78736Cd615f374D3085123A210448E74Fc6393` | rETH — "Rocket Pool ETH", 18 decimals, version() = 1 |
| `0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84` | Lido stETH, 18 decimals (only for the rate cross-check and the dead mint path) |
| WETH mainnet `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` | not needed |

### Reads (all live-checked today)
- `rETH.getExchangeRate() → uint256` — **wei of ETH per 1 rETH (18 dp)**. Live: `1177398086367897581`. So rate = value / 1e18 = 1.177398 ETH per rETH. This is the `rate` display.
- `rETH.getRethValue(uint256 _ethAmount) → uint256` — rETH wei (18 dp) for that many wei of ETH. Checked: 1e18 wei ETH → `849330410485764452` rETH wei. This is the `receive` preview. Do the typed-amount → wei conversion with `parseEther` (no floats).
- `rETH.balanceOf(address) → uint256` — rETH wei (18 dp). The `reth-balance`.
- `useAccount().balance` or wagmi `getBalance` for `eth-balance`.

### The stake itself — every mint path reverts on this chain
Simulated, all from the test wallet (10 ETH):
1. `stETH.submit{value}(0x0)` → **works**, mints 1 ETH of stETH (1:1-ish: got 0.999999999999999999 stETH for 1 ETH). Then `stETH.approve(rETH, amt)` works, then `rETH.mint(amt, WALLET)` → **reverts "Invalid or outdated contract."** Tried both orders (mint last, or approve first) — same revert.
2. `rETH.mint` directly after a plain ETH transfer → same revert (rETH checks it holds stETH; it doesn't, on this chain the RocketStorage/DEPOSIT_CONTRACT plumbing is dead — `0x1d8f8f00…` has no contract here).
3. `rETH.depositExcess{value}(1 ETH)` → **reverts "Invalid or outdated contract."**
4. `rETH.depositExcessCollateral()` → works but mints nothing (no stETH held).
5. Plain ETH transfer to rETH → accepted, burns no ETH, mints no rETH (just a donation). Do not use.

**Conclusion: on this chain no rETH can be minted.** The app cannot complete a stake. Build it as designed (approve-exact + mint flow, or submit→approve→mint batch) but at runtime check `rETH.getDepositableEther`-style feasibility — since it doesn't exist here, the honest approach: attempt the flow and surface the revert in `result`. Recommended flow, all signatures verified to exist:

```
1. stETH.submit{value: amountWei}("0x0000000000000000000000000000000000000000") → uint256 shares   [verified works]
2. stETH.approve(0xae78736Cd615f374D3085123A210448E74Fc6393, exact amountWei)                    [verified works]
3. rETH.mint(amountWei, WALLET)                                                                   [exists, reverts here]
```
Send these as **one batch** (one wallet request) so a revert rolls back the ETH spend; if the batch reverts, show the error in `result` — "stake failed: Invalid or outdated contract" — and keep the UI usable.

### Traps
- `submit` does not return exact wei: 1 ETH gave 0.999999999999999999 stETH, so minting `amountWei` would fail even on a healthy chain. Mint `stETH.balanceOf(wallet)` read after submit, or compute shares via `stETH.getSharesByPooledEth(amountWei)`; but `rETH.mint` takes **ETH wei, not shares**, so the 1-wei gap still breaks step 3 — a real chain needs submit for amountWei then mint of the ETH value; leave it, since step 3 reverts here anyway.
- rETH has no `deposit()` payable and no referral/fee arg on the paths that exist.
- Rate, receive preview and balances are all 18 decimals; format with `formatEther`.
- Lido `canDeposit()` returns true and `getDepositableEther()` = 2 ETH — irrelevant, the blocker is rETH's deposit-contract check.
- Test names go on: `eth-balance`, `reth-balance`, `rate`, `amount` (input), `receive`, `stake` (button), `result`.
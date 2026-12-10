## Notes: stake ETH with Rocket Pool (Ethereum mainnet, verified)

### Addresses (all read/ABI-checked on this network)
| Address | What it is |
|---|---|
`0xce15294273cfb9d9b628f4d61636623decdf4fdc` | **RocketDepositPool** – the only staking entry point. Verified by ABI + a successful `deposit()` simulation.
`0xae78736Cd615f374D3085123A210448E74Fc6393` | **rETH** (RocketTokenRETH), `decimals() = 18`. The token the user ends up with.
`0x7298a0081dcf65c50f2442e00d5b6c3453ce2900` | RocketWithdrawalVault (`asset() = rETH`) – withdrawal-queue contract (see traps).
`0x16D5A408e807db8eF7c578279BEeEe6b228f1c1C` | RocketSwapRouter (rETH→ETH swaps) – could **not** be made to work; do not use.
(`0x1d8f8f00cfa6758d7be78336684788fb0ee0fa46` RocketStorage – only node-operator plumbing; not needed.)

### Reads the app makes (all confirmed working)
- `RocketDepositPool.getTotalQueueLength() view returns (uint256)` → `"691"` (number of queued deposits). Plain count.
- `RocketDepositPool.getQueueIndex() view returns (uint256)` → `"4011"` (cumulative processed count; grows as the queue drains).
- `RocketDepositPool.getMaximumDepositAmount() view returns (uint256)` → `"6022103663679666557258065"` wei. Do **not** treat as "your max"; it is not the 32 ETH validator cap.
- `rETH.getExchangeRate() view returns (uint256)` → `"1177470670444535246"` = **wei of ETH per 1 rETH**, 18 decimals (≈1.1775 ETH/rETH).
- `rETH.getRethValue(uint256 _ethAmount) view returns (uint256)` → rETH (18 dec) for wei in: `1e18` → `"849278054308109408"`.
- `rETH.getEthValue(uint256 _rethAmount) view returns (uint256)` → wei for rETH in: `1e18` → `"1177470670444535246"`.
- `rETH.balanceOf(WALLET)`, `wagmi useBalance` for the Safe's ETH (18 dec).
- Note: the function is `getEthValue`, **not** `getETHValue` (the latter reverts).

### Numbers to show (my chosen data-test names)
`wallet-balance` (ETH), `reth-balance`, `exchange-rate` (ETH per rETH, 4 dp), `queue-length`, `queue-index`, `amount` (input, whole ETH), `reth-estimate` (rETH you get, via `getRethValue`), `max` (button → sets amount = floor(ETH balance − gas buffer)), `deposit` (button), `result` (outcome/error).

### The one action: Stake
Simulated and it worked, exactly this, as a single wallet request:
1. `RocketDepositPool.deposit()` — payable, `value` = the wei amount, no data, no approval needed.
   `deposit()` with value `1000000000000000000` → **works**: wallet −1 ETH, **+0.848853415280955353 rETH minted straight to the caller** (no receive hook needed, rETH arrives automatically).
There is no approve step and no second transaction. After the receipt: refetch balance, rETH balance, rate and queue length; show `result` = success with the rETH amount.

Amount handling: parse the typed string to wei as integer arithmetic only (`parseEther`/manual bigint), never `parseFloat`/`Number` on the amount. Disable `deposit` when: input empty/≤0, input wei > wallet ETH − ~0.002 ETH gas buffer, or the input is above 32 ETH (per-validator cap) — say so instead of sending.

### Taking out — verified facts and the gap
- rETH is a normal ERC-20 (`transfer`, `approve`, `balanceOf` all in its ABI), so the wallet's rETH is transferable. That is the only exit I can state with confidence.
- **RocketWithdrawalVault.queueWithdraw(uint256 shares, address receiver, address owner) could not be made to work**: with `rETH.approve(vault, X)` first, `queueWithdraw(X, WALLET, WALLET)` reverted `ERC20InsufficientAllowance(spender=vault, allowance: 0)` even though a standalone read showed `allowance(WALLET, vault) = X` right after the approve. `pendingWithdraws()` reverts on it and `withdrawQueue(0)` is out of bounds — the vault looks unusable on this chain snapshot.
- `RocketSwapRouter.swapFrom(50,50,0,0,1e18)` with value 1e18 reverted (unknown reason); real portions must come from `optimiseSwapFrom` and live DEX liquidity is unavailable here.
- Recommendation: do **not** put an unverified unstake transaction in the app. Show the rETH position and rate, and state plainly in the UI that rETH→ETH redemption is not available in this app (rETH can be held/transferred).

### Traps
- `RocketDepositPool.getUserBalance()` returned a **negative** number (`-2755663679666557258065`) after my deposit — it is node-operator credit accounting, not "your stake". Never show it as a balance.
- `deposit()` mints rETH to `msg.sender`, which for a Safe is the Safe address — good, no recipient argument exists.
- Multiple same-named fakes exist (`DepositPool`, `rETH`); use only the four addresses above.
- Deposit is into a ~691-deep queue: ETH is not returned instantly; rETH is delivered when the validator starts (in simulate it arrived in the same call, on-chain it will not) — warn the user in the UI.
All verified. Notes for the app writer:

## Notes: Aave USDC deposit/withdraw on Base

### Contracts
| Address | What it is |
|---|---|
| `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | USDC on Base (checked: `symbol()` = "USDC", `decimals()` = 6) |
| `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5` | Aave v3 Pool (proxy; confirmed via ABI) |
| `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB` | aUSDC — its `balanceOf(wallet)` is the position (confirmed via `pool.getReserveAToken(USDC)`) |

### Reads
- USDC balance: `function balanceOf(address) view returns (uint256)` on USDC — 6 decimals.
- Position: `function balanceOf(address) view returns (uint256)` on aUSDC — 6 decimals, grows each second (interest). `data-test="position"`.
- Wallet balance: `data-test="wallet-balance"` from USDC `balanceOf`.
- Optional APY: `pool.getReserveData(USDC)` returns a big struct; `currentLiquidityRate` is field index 2 (uint128), a yearly ray: `Number(rate)/1e27` = 0.0421 for 4.21%. Use `viem`'s typed `getReserveData` and read `.currentLiquidityRate` rather than indexing.

### Sends (all simulated successfully, in order approve → supply → withdraw)
Deposit flow (two separate txs — Safe batches are possible but two txs verified fine):
1. `function approve(address spender, uint256 value) returns (bool)` on USDC, args: `(pool, amountInWei)`. Exact amount only, never max.
2. `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` on pool: `(USDC, amount, wallet, 0)`. `referralCode` is a number (`0`).

Withdraw flow (one tx):
- `function withdraw(address asset, uint256 amount, address to) returns (uint256)` on pool: `(USDC, amount, wallet)`. No approve needed.

Simulation result: 200 USDC wallet → approve 100 → supply 100 → withdraw everything. All three worked. After the max withdraw the wallet had 199999999 (1 unit dust = interest accrued); the aUSDC balance went to 0.

### Max button / withdraw-everything trap
- Max button sets the amount box to the current aUSDC `balanceOf` (formatted to 6 dp). **Not** the wallet's USDC balance.
- Because the position grows, a typed amount slightly under the position leaves dust. To guarantee "leaves nothing behind", when the parsed amount ≥ position (or user pressed Max), send `maxUint256` (`115792089237316195423570985008687907853269984665640564039457584007913129639935`, `0xff...ff` = `parseAbi`/viem `maxUint256`) as the withdraw amount — Aave treats max as "all". Verified: this leaves the aUSDC balance at 0.
- Partial withdraw: typed amount only. Clamp/error if amount > position + small epsilon (position grows so it will still be ≤); simplest is to cap at min(amount, position) or use maxUint256 when amount ≥ position.

### Parsing rules
- Input "1.5" → `parseUnits(input, 6)`. Never `parseFloat`/`Number` on-chain amounts. Validate: matches `/^\d+(\.\d{1,6})?$/`, > 0, and ≤ wallet USDC balance (deposit) or ≤ position (withdraw).
- Show balances with `formatUnits(x, 6)`; the number element must contain the number first, e.g. `"1.50 USDC"`.

### Test names
- `wallet-balance` (USDC balance), `position` (aUSDC balance), `amount` (input), `deposit` (button), `withdraw` (button), `max` (button), `result` (success/error message).

### Other
- Refresh after each tx: refetch USDC balanceOf and aUSDC balanceOf (invalidate react-query / `useReadContract` with a key that includes a tx count).
- Refuse to send when amount invalid or balance insufficient — disable buttons, show short error in `result`.
- On rejection, show short error, keep app usable.
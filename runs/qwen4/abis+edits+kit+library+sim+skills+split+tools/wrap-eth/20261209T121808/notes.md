## Notes for the app writer

**Contract:** WETH9 on Base — `0x4200000000000000000000000000000000000006`. Verified via `abi` and `read`: `decimals()` = 18, `symbol()`/`name()` = WETH/WETH9 (library note also confirms this is the Base WETH). 18 decimals, same as ETH wei — parse amount strings with `parseUnits(amount, 18)` in bigint, never floats.

**Functions used (full signatures):**
- Read: `function balanceOf(address) view returns (uint256)` on the WETH contract — wallet's WETH balance, in wei (18 dp).
- Read: wallet's ETH balance via the wallet's Safe Apps provider `eth_getBalance` (chain read only, no public RPC). Wei.
- Send: `function deposit() payable` — wraps; the ETH is the call's `value` (wei). No arguments.
- Send: `function withdraw(uint256 wad)` — unwraps; `wad` in wei.

No approve is ever needed: wrap sends ETH directly as value; unwrap sends the WETH contract itself as the `to`. (Rule 4 about exact approvals doesn't apply here.)

**User actions (both verified in `simulate`):**
- Wrap `X`: single call — `{to: WETH, signature: "function deposit() payable", value: X_wei}`. Simulated 1 ETH deposit: works.
- Unwrap `Y`: single call — `{to: WETH, signature: "function withdraw(uint256 wad)", args: [Y_wei]}`. Simulated after a deposit of 1 ETH, withdraw of 0.5 ETH: works; afterwards `balanceOf(WALLET) = 500000000000000000` (0.5 WETH), wallet net −0.5 ETH. Correct behavior.

Each action is one call, so it's naturally one wallet request — no batching needed, but send it through the Safe Apps SDK transaction (or provider) as a single transaction.

**Pre-flight checks before enabling buttons (rule 6):**
- Amount matches `^\d+(\.\d+)?$`, > 0; convert with `parseUnits`.
- Wrap: `amountWei <= ethBalance` (leave gas headroom in mind — a strict `<=` fails if the user types their full balance; either require a small margin or let the wallet error surface as a short message).
- Unwrap: `amountWei <= wethBalance`.
- Disable the button and/or show a short message when either fails.

**After a transaction lands:** invalidate/refetch the `balanceOf` query and the ETH balance (Safe Apps SDK / provider event or a small delay + refetch), and show success in the `result` element.

**Errors:** catch the rejection from the wallet ("user rejected" etc.) and show a short error in `result`; leave the app usable (rule 7).

**Test names:** `data-test="eth-balance"`, `"weth-balance"` (number first in the text, e.g. "1.5 ETH"), `"amount"` (input), `"wrap"`, `"unwrap"`, `"result"`.

**Traps:** decimals are 18, not 6 — no scaling difference between ETH and WETH, so display both with `formatEther`/`formatUnits(x, 18)`. Get the wallet address and chain from the Safe Apps SDK, never assume Base mainnet. Don't use `window.ethereum`.
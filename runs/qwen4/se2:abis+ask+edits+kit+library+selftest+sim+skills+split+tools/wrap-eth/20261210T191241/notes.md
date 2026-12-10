Notes for the app writer:

## What to build
A wrap/unwrap page for ETH ↔ WETH on Base. Two tabs (Wrap / Unwrap), an amount input with a **Max** button, a submit button per tab, and a `result` element for the outcome or error.

## Contract
- **WETH9 on Base:** `0x4200000000000000000000000000000000000006` — 18 decimals (verified with `decimals()`). This is the canonical Base WETH (most-used address per `find`).
- No approval is ever needed: wrap sends ETH as call value; unwrap pulls WETH directly from the caller. Do **not** add an approve step.

## Reads (verified)
- `function balanceOf(address) view returns (uint256)` on WETH → wallet's WETH balance, wei (18 dec). Verified: returns `0` for a fresh wallet.
- ETH balance: wagmi `useAccount().address` + native balance hook (e.g. `useBalance`), or `client.getBalance` — not from WETH contract.
- WETH symbol/decimals from the contract: `symbol()`, `decimals()` (18 confirmed).

## Transactions (both simulated successfully)
**Wrap:** `function deposit() payable returns ()` — value = amount in wei. Simulated with 1 ETH: wallet lost 1 ETH, WETH `balanceOf` rose by 1e18.
**Unwrap:** `function withdraw(uint256 wad) returns ()` — `wad` in wei (18 dec). Simulated: withdrew 0.5e18 after wrapping, wallet got 0.5 ETH back, WETH balance dropped to 0.5e18. Confirms the pair round-trips and units are wei/18-decimals.

## User actions (ordered, exactly one wallet request each)
- **Wrap:** parse amount string → wei via `parseEther` (or string math; never parseFloat). One transaction: WETH `deposit()` with `value: amountWei`. Guard first: amount > 0, amount ≤ ETH balance minus an estimated gas buffer, valid decimal string (e.g. regex `^\d+(\.\d+)?$`).
- **Unwrap:** one transaction: WETH `withdraw(amountWei)`. Guard: amount > 0, amount ≤ WETH `balanceOf(wallet)` (no gas buffer needed — WETH pays gas back as ETH).
- **Max button:** Wrap tab → set amount to ETH balance minus a small gas reserve (e.g. subtract 0.0005 ETH, clamp at 0); Unwrap tab → set amount to full WETH balance.
- After each tx receipt: set `result` ("Wrapped X WETH" / "Unwrapped X ETH"), clear/refresh the input, and refetch WETH balance and ETH balance.

## UI numbers (give data-test names)
- `wallet-balance` — native ETH balance (number first: "10 ETH").
- `weth-balance` — WETH `balanceOf`.
- `total-balance` — ETH + WETH combined, optional but nice.
- `amount` — text input; `max` — Max button; `wrap` — wrap button; `unwrap` — unwrap button; `result` — outcome/error element; `tab-wrap` / `tab-unwrap` for switching.

## Traps
- The wallet is a Safe: no unlimited approval anywhere; never call `approve` at all here.
- WETH `deposit` is payable with the value set on the same call — do not send ETH separately.
- Use `parseEther`/string parsing only; `Number(amount)` can lose precision — keep everything in `bigint` wei.
- Wrap Max must reserve gas or the tx reverts for insufficient value; unwrap Max is exact (gas comes out of the withdrawn ETH).
- User cancel / revert: catch, show short error in `result`, keep the form usable, don't leave a stale loading state (reset on `useEffect` of chainStatus or on error).
- Refresh balances after landing (invalidate wagmi queries), and ideally watch `Deposit`/`Withdrawal` events or poll `balanceOf` since wrapping is 1:1 and both numbers move.
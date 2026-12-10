# Notes for the app writer: WETH wrap / unwrap on Ethereum mainnet

## Contract used
- **WETH9** — `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` — verified via `find` (the in-use one, 1.7M+ daily events), `abi` and reads. Confirmed on chain: `symbol()` = `"WETH"`, `decimals()` = **18**.
- No approval is needed for either action. WETH9's `deposit()` and `withdraw()` both operate on the caller's own ETH/WETH; there is no third party and no token being spent. Do **not** add an approve step.

## Functions the app reads (all verified working)
- `function balanceOf(address) view returns (uint256)` on WETH9 — **WETH balance in wei (18 decimals)**. Use the wallet's own address.
- `function symbol() view returns (string)` → `"WETH"`
- `function decimals() view returns (uint8)` → `18`
- Native ETH balance: use wagmi's ETH balance for the wallet address (the Safe), not a contract read.

## Functions the app sends (both simulated successfully in order)
1. **Wrap** — `function deposit() payable`
   - ETH amount = the call's `value`, in wei.
   - Simulated: wallet sent 1 ETH → worked.
2. **Unwrap** — `function withdraw(uint256 wad)`
   - `wad` = WETH amount in wei (18 decimals).
   - Simulated after the wrap: withdrew 0.5 ETH → worked, WETH balance became 0.5 ETH worth.
   - Simulation net result: wrap 1 then withdraw 0.5 → wallet −0.5 ETH, 0.5 WETH left. Correct.

## App layout and numbers
- Show: **ETH balance**, **WETH balance**, **total (ETH + WETH)** — total is meaningful since 1 WETH = 1 ETH always (18/18 decimals, no price oracle needed).
- Two tabs or two columns: **Wrap** and **Unwrap**, each with an amount input (whole-coin string, parse with `parseEther` — never floats), a **Max** button, and a submit button.
- Suggested `data-test` names: `wallet-balance`, `weth-balance`, `total-balance`, `amount`, `max`, `wrap`, `unwrap`, `result`. The `result` element holds the last outcome or error.

## User actions (verified order)
- **Wrap**: parse amount → build tx `{ to: WETH9, data: deposit(), value: amountInWei }` → one wallet request → on receipt, refetch balances, show success in `result`.
- **Unwrap**: parse amount → `withdraw(amountInWei)` → one wallet request → refetch, show success in `result`.

## Validation before sending (rule 6)
- Wrap disabled if: amount ≤ 0, amount (in wei) **> ETH balance minus a gas reserve** (deposit sends `value` = amount; leaving the whole balance fails on gas — e.g. suggest max = balance − ~0.002 ETH, or just disable when value > balance and let the wallet's gas handling surface the error; safer: cap Max at balance − reserve).
- Unwrap disabled if: amount ≤ 0, amount > WETH balance.
- Amount must match a plain decimal pattern (e.g. `/^\d*\.?\d*$/`); invalid input → short message in `result`, button disabled.

## Traps found
- WETH9's `deposit()` is payable with **no arguments** — encode as empty data with `value`; a common mistake is passing the amount as an argument. There is no `deposit(uint256)`.
- All amounts are 18-decimals on both sides; ETH and WETH are 1:1, so no rate or slippage exists — don't invent one.
- The wallet is a **Safe contract**: gas costs real ETH from the Safe balance; Max on wrap must reserve gas or the tx reverts.
- On rejection/cancellation, catch the error, put a short message in `result`, keep the UI usable (rule 7).
- Refresh balances after each receipt (rule 8); balances are read via wagmi queries so `refetch` all of them.
- Only one contract address is involved; do not use the Base WETH address `0x4200...0006` — this app is Ethereum mainnet.
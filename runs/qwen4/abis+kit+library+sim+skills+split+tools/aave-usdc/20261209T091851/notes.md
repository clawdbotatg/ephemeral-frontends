All verified. Notes:

# Aave USDC deposit/withdraw on Base — research notes

## Contracts (all Base, chainId 8453)
- **USDC**: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` — 6 decimals (read `decimals()` = 6). All amounts on chain are 6-decimal integers.
- **Aave v3 Pool**: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5` (proxy; verified ABI has `supply`, `withdraw`, `approve`-style flows).
- **aUSDC / position**: `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB` — `balanceOf(wallet)` is the position, denominated in USDC (6 decimals), grows with interest. Library says its symbol shows as "aBasUSDC" on Base. The position display should use this token's `balanceOf`.

## Functions the app uses
Reads (via the wallet's client):
- `function balanceOf(address) view returns (uint256)` on USDC → wallet's USDC balance, 6 decimals.
- `function balanceOf(address) view returns (uint256)` on aUSDC → Aave position, 6 decimals (USDC value).

Transactions (sent as Safe batches — one signature per action):
- **Deposit** (batch of 2):
  1. USDC: `function approve(address spender, uint256 value) returns (bool)` — spender = pool, value = exact amount in 6-dec units (never max/unlimited).
  2. Pool: `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` — asset = USDC, amount = same 6-dec units, onBehalfOf = wallet address, referralCode = 0.
- **Withdraw** (single call):
  - Pool: `function withdraw(address asset, uint256 amount, address to) returns (uint256)` — asset = USDC, to = wallet. For the Max/withdraw-everything case pass `maxUint256` (viem `maxUint256` = 115792089237316195423570985008687907853269984665640564039457584007913129639935), which takes the whole position including accrued interest. A typed amount withdraws exactly that many 6-dec units.

## Simulated and confirmed working (in order)
- Deposit: `approve(USDC, 5_000_000)` → `supply(USDC, 5_000_000, WALLET, 0)` → wallet gained 4.999999 aUSDC, USDC debited 5. Works.
- Partial withdraw: `withdraw(USDC, 2_000_000, WALLET)` → works, aUSDC balance decreased correctly.
- Full withdraw: `approve` + `supply(5_000_000)` then `withdraw(USDC, maxUint256, WALLET)` → works; aUSDC balance ended at **0** and USDC returned to 9.999999 (gained 0.000001 interest). Max withdraw leaves nothing behind.

## App behavior notes (verified semantics)
- **Max button**: fills the box with the aUSDC `balanceOf` (the position), not the wallet's USDC balance.
- **Withdraw with that amount**: since the position grows with interest between reading and the transaction landing, typing the exact position can leave dust. For the Max case the app should send `maxUint256` (proven to empty it); or send the typed amount but note dust. Simplest: when the typed amount equals the whole position (or a "withdraw all" flag is set), use `maxUint256`. A partial typed withdraw works exactly.
- **Validation before sending**: amount parses to an integer of micro-USDC (parse string manually, e.g. split on "." and pad to 6 digits — no floats), > 0, and for deposit ≤ wallet USDC balance; for withdraw ≤ position. Disable the button or show an error otherwise.
- **After a tx**: invalidate/refetch both `balanceOf` reads and show success in `result`.
- Wallet address and network come from the Safe Apps SDK (no `window.ethereum`); reads go through the wallet's client only.

## Traps
- USDC has 6 decimals, not 18 — format/parse accordingly.
- Approve exactly the typed amount only; reset/approve exact amount each deposit (a stale larger allowance is fine but rule says exact).
- aUSDC balance grows continuously; a typed withdraw of "the old position" will fail or leave dust — use `maxUint256` for full exit.
- `withdraw` returns `uint256`; `supply` returns nothing — don't expect return values.
- Pool is a proxy — call it at `0xA238...93F98d1c5` (the ABI tool follows the proxy).
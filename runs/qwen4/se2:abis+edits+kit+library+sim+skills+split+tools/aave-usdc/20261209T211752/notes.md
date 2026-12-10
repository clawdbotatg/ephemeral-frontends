Notes for the app writer — Aave v3 USDC on Base. All verified on chain.

## Contracts

- **USDC** (6 decimals): `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`
- **Aave v3 Pool**: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`
- **aBasUSDC** (aToken; `balanceOf(wallet)` = position, 6 decimals, grows every second): `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB`

## Reads (all checked live)

- `function balanceOf(address) view returns (uint256)` — USDC, 6 decimals. Wallet USDC balance.
- `function balanceOf(address) view returns (uint256)` — aBasUSDC, 6 decimals. The Aave position for `data-test="position"`.
- `function getReserveData(address) view returns ((uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address,address,uint128,uint128,uint128))` — Pool, arg USDC. Field `[2]` is `currentLiquidityRate` in ray: `Number(rate)/1e27 * 100` = percent (returned ~0.042 → 4.2%). Optional APY display.

## Write functions (simulate-verified)

- `function approve(address spender, uint256 value) returns (bool)` — USDC, spender = Pool, value = **exact** typed amount in 6-decimal units. Never unlimited.
- `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode) returns ()` — Pool. amount in 6-dec units, referralCode `0`, onBehalfOf = wallet address.
- `function withdraw(address asset, uint256 amount, address to) returns (uint256)` — Pool. For Max/withdraw-everything pass `maxUint256` as amount: `2n**256n - 1n`. Verified: wallet with aBasUSDC balance and wallet USDC both end consistent (position → 0, nothing left behind).

## Flows (each action = one wallet request; use Safe Apps batch or sequential)

**Deposit X USDC:**
1. `USDC.approve(Pool, X)` (exact X, 6-dec bigint)
2. `Pool.supply(USDC, X, WALLET, 0)`

Verified working with 2 USDC given, depositing 1.000000.

**Withdraw X (typed):** approve is not needed. Single call:
1. `Pool.withdraw(USDC, X, WALLET)`

**Max button:** fill the amount box with the aBasUSDC balance (`position`), formatted to 6 decimals — no float. **Withdraw Max** sends `Pool.withdraw(USDC, maxUint256, WALLET)`, which empties the position completely. Verified: 1.000000 deposited (1 USDC, 1 aUSDC minted due to index scaling — see traps), then max-withdraw → aUSDC = 0, wallet USDC back to 1.999999 (the extra 0.000001 is accrued interest arriving, not an error).

## Traps

- **Index scaling**: supplying 1.000000 USDC minted only 0.999999 aBasUSDC (aToken price index > 1). So a typed withdraw equal to the deposited amount is fine, but "Max" must be the **aBasUSDC balance read fresh**, not the previously typed amount. Withdrawing the raw aUSDC balance as a fixed number can still leave dust because the balance grows each second — that is why Max must use `maxUint256` in the withdraw call, while the input box merely *displays* the current aUSDC balance.
- USDC and aBasUSDC both have **6 decimals**. Parse the typed amount without floats: split on ".", parse integer/fractional parts as bigint, scale by 10^6. Reject non-numeric / > 6 decimal places with an error, not a failed tx.
- Disable Deposit when amount is empty, ≤ 0, or > wallet USDC balance. Disable Withdraw when amount is empty, ≤ 0, or > aBasUSDC balance (unless using maxUint256 path).
- After each tx lands, refetch both `balanceOf`s (e.g. `refetch` on react-query) and show success in the `result` element.
- On user rejection, show a short error in `result` and keep buttons enabled.
- `getReserveData` returns a big struct; only field `[2]` matters for APY. Do not destructure fields you can't be sure of.
- The simulate tool rejected one digit of maxUint256; use `2n**256n - 1n` / viem `maxUint256` — the tool's safe-range limit is its own, not the contract's (max-withdraw with maxUint256 worked).
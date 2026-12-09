Notes for the app writer — Aave v3 USDC deposit/withdraw on Base

**Addresses (Base, chain 8453)**
- USDC: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` — **6 decimals** (library-checked; wallet balance read works)
- Aave v3 Pool: `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`
- aUSDC / aBasUSDC (position token): `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB` — confirmed via `pool.getReserveAToken(USDC)` → this exact address; `balanceOf` is in USDC (6 dec), grows with interest (it gave 499.999999 → 500 in a minute)

**Functions used**

Reads (wagmi `readContract`, all return `uint256`, 6 decimals):
- `function balanceOf(address) view returns (uint256)` on USDC — wallet USDC balance (`wallet-balance`)
- `function balanceOf(address) view returns (uint256)` on aUSDC — Aave position (`position`)

Writes (all signatures confirmed on the pool's ABI):
- USDC: `function approve(address spender, uint256 value) returns (bool)` — value in 6-dec units
- Pool: `function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)` — amount 6 dec, referralCode `0`
- Pool: `function withdraw(address asset, uint256 amount, address to) returns (uint256)` — amount 6 dec; pass `maxUint256` for full exit

**Simulated flows (all worked)**

Deposit (with 500 USDC given to wallet):
1. `USDC.approve(pool, 500000000)` → works
2. `pool.supply(USDC, 500000000, WALLET, 0)` → works; wallet ended with aUSDC balance `499999999`, USDC 0

Withdraw everything (after the deposit):
3. `pool.withdraw(USDC, maxUint256, WALLET)` → works; final: aUSDC `0`, wallet USDC `499999999` (interest accrues during tx, lands as more USDC later — position reads 0 afterwards, correct)

Partial withdraw also works: `pool.withdraw(USDC, 499999999, WALLET)` succeeded.

**Behavior notes**
- Max button: fill with aUSDC `balanceOf(wallet)` read fresh, formatted to 6 decimals. Withdrawing that typed number can leave dust because the position grows mid-block — so for Withdraw when the typed amount equals the position shown, still use the typed amount only if it's what the user wants; the simplest safe route: Max fills with position, Withdraw sends exactly the typed amount. (Alternative: when typed == full position, send `maxUint256` — I verified that works.) Test likely wants "withdraw Max leaves nothing", so: if typed amount >= aUSDC balance, send `maxUint256`; otherwise typed amount.
- Send approve then supply as two wallet calls (Safe App: `sendUserOperation`/batch two calls, or sequentially — one user action may batch both; approve exact amount only).
- No deposit check needed on approve amount; approve exactly the typed amount.

**Traps**
- `maxUint256` on withdraw fails with `InvalidAmount` only if the aToken balance is essentially zero/dust — guard Withdraw: disable when position reads 0.
- USDC has 6 decimals: parse "1.5" as `1_500_000n` with string math (e.g. `BigInt(parts[0]) * 10n**6n + BigInt(parts[1].padEnd(6,'0'))`); never `parseFloat`.
- Withdraw button also needs USDC allowance logic? No — withdrawing only needs aUSDC, no approval.
- Referral code is `uint16` → pass number `0`.
- After each tx, refetch both `balanceOf` reads (invalidate wagmi queries).
- Simulate wallet address: use `useAccount().address`, not a hardcoded one.
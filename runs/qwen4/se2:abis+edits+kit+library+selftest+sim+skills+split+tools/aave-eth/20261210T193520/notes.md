## Notes (research only)

### Verified with tools
- **WETH (Ethereum, 18 decimals): `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2`** — read its ABI with `abi`. Confirmed functions: `deposit() payable`, `withdraw(uint256 wad)`, `approve(address,uint256)`, `balanceOf(address)`, `totalSupply()`, `decimals()`.
- **Aave v3 flow/units from the library** (documented for Base, chain 8453):
  - Pool `0xA238Dd80C259a72e81d7e4664a9801593F98d1c5`, aUSDC `0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB`.
  - `pool.supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)`; `referralCode` is a plain `number` (`0`).
  - `pool.withdraw(address asset, uint256 amount, address to)`; pass `maxUint256` to take everything (typed numbers leave dust because the position grows).
  - `pool.getReserveData(asset)` returns a struct whose `aTokenAddress` is what you hold; **"read them, never guess them"**.
  - Position = `aToken.balanceOf(wallet)`; it grows every second (interest).

### NOT verified — the mainnet Aave v3 Pool
I could not confirm any Aave v3 Pool on this chain, and I have no tool calls left.
- `0x87870Bca3F3fD6335C3F4ce8392D69350B4fA3E8` (the mainnet address from memory): read says **"There is no contract at this address on this network."** Treat as wrong; do not ship it as fact.
- `find "AaveV3Pool"` returned 5 addresses that exist and have code: `0x6950e155d786a7aebc0b0bfc71d623660db3f078`, `0x2bad931b0da860fdbbed0a2801f22231831bf4b9`, `0xb1ba2cbdc08a6596e52f54f66191c227f56fe433`, `0x2a1c5210c4837b5b71643a88ee88af59b13eae5a`, `0xc1189df13790a21e5412aa3c9d5f4682f760757d`. All **reverted** on `getReserveData(0xC02aaA…756Cc2)` with the v3.0 15-field struct (either not pools, or a different field order — e.g. Aave v3.5). Names on this chain are self-published, so none is trustworthy.
- `find "PoolAddressesProvider"`: 150+ hits, none named `AaveV3PoolAddressesProvider`. Not usable without more probing.

**So the app must resolve the pool at runtime, not hard-code it.** Recommended: try candidate pool addresses (start with `0x87870Bca3F3fD6335C3F4ce8392D69350B4fA3E8`, then the five above), call `getReserveData(WETH)` on each with a tolerant decode (try both the v3.0 15-field and a bare `address` return), keep the first that yields a plausible `aTokenAddress` (`0x…`, not zero), then confirm it with `aToken.name()`/`symbol()` and `underlyingAssetAddress() == WETH`. Cache the winner. If none works, show the error in `data-test="result"` and keep the page usable — do not send anything.

### Functions the app reads
- `WETH.balanceOf(address)` / wallet ETH: use wagmi's `useBalance()` (no RPC).
- `aToken.balanceOf(address)` → the position, 18 decimals (wei → ETH by `/1e18`).
- Optional APY: `getReserveData(WETH)` rate field is a yearly rate in **ray** (1e27); `Number(rate)/1e27*100` = percent.

### Transactions (Aave v3, ETH in / ETH out) — pattern from library, **not simulated** (no verified pool to simulate against)
Deposit, one batch:
1. `WETH.deposit()` with `value = amountInWei`
2. `WETH.approve(pool, amountInWei)` — exact amount, never max
3. `pool.supply(WETH, amountInWei, WALLET, 0)`

Withdraw, one batch:
1. `pool.withdraw(WETH, amountWei, WALLET)` (`maxUint256` for Max)
2. `WETH.withdraw(amountWei)` — the same amount just received, so the wallet ends with native ETH, not WETH

### Traps
- No `window.ethereum`, no connect button; address/network from `useAccount()`.
- Parse the typed amount as a **string** → wei with bigint math (`"1.5"` → `15n * 10n**17n`). Never `parseFloat`.
- `max` must fill from the live `aToken.balanceOf` read, not from what was typed.
- Approve exactly what will be spent; reset to `0` if you ever approve more.
- Position grows: withdraw the balance read immediately before sending, or use `maxUint256`.
- Refuse deposit > wallet ETH minus gas; disable the button and show a short message.
- After each tx: `refetch` balances and the position, show success in `data-test="result"`.
- `data-test` names: `eth-balance`, `position`, `amount`, `deposit`, `withdraw`, `max`, `result`; number elements hold the number first (`"1.5 ETH"`).
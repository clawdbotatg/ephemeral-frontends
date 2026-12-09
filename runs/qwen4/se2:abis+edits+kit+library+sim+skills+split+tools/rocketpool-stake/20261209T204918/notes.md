All checks done. Notes:

```tsx
// RESEARCH NOTES — Rocket Pool ETH staking app (Ethereum mainnet)

## Contracts (all read/verified with tools)

- rETH (Rocket Pool ETH): `0xae78736Cd615f374D3085123A210448E74Fc6393`
  name() = "Rocket Pool ETH", decimals() = 18.
- RocketDepositPool (the staking contract, IN USE on chain):
  `0xce15294273cfb9d9b628f4d61636623decdf4fdc`
- (Info only, not needed: RocketStorage `0x1d8f8f00cfa6758d7be78336684788fb0ee0fa46`
  returns zero for deposit_contract keys on this chain — don't use it.)

## Reads the app makes

1. Wallet ETH: wagmi `useBalance` / `getBalance` on the wallet address (wei; ETH = /1e18).
2. Wallet rETH: `rETH.balanceOf(address) view returns (uint256)` — wei (18 dec).
3. Rate: `rETH.getExchangeRate() view returns (uint256)`
   - Checked live: returns 1177398086367897581 → 1.177398086367897581 ETH per 1 rETH, 18 decimals.
   - Test `rate` wants "ETH per 1 rETH": display Number(rate)/1e18, e.g. "1.1774".
   - (1/rate is rETH per ETH; do NOT invert by mistake.)
4. Preview (live, every keystroke): `rETH.getRethValue(uint256 _ethAmount) view returns (uint256)`
   - arg = ETH amount in wei; return = rETH amount in wei (18 dec).
   - Checked: getRethValue(1e18) = 849330410485764452; getRethValue(32e18) = 27178573135544462472.
   - Use this instead of hand-math with the rate, so `receive` matches exactly what the contract will mint.

## The transaction (simulated, works)

Staking needs NO approval — the pool takes plain ETH with msg.value. One call only:

1. `RocketDepositPool.deposit() payable` with value = exact wei of the typed amount, to
   `0xce15294273cfb9d9b628f4d61636623decdf4fdc`.

Simulate result (from the test wallet, 10 ETH): call works, wallet −1 ETH,
+0.84890574528052157 rETH credited to the wallet, balanceOf(WALLET) = 848905745280521570.
rETH arrives automatically; there is no receiver argument.

- `getMaximumDepositAmount()` = 6021943663679666557258065 wei (~6M ETH) — no practical cap; don't bother checking it.

## User flow in the app

- Read `eth-balance` (wallet ETH), `reth-balance`, `rate` (getExchangeRate) on load; refresh with
  `useQuery` invalidation / `refetch` after the tx lands (test rule 8).
- Input `amount` (typed "1.5" = whole ETH). Convert to wei with a string bigint path
  (e.g. parse integer/fraction parts, `BigInt(whole) * 10n**18n + BigInt(frac padded)`), never parseFloat/Number.
- `receive` = getRethValue(wei) live, shown in rETH (wei /1e18, ~6 dp).
- Enable `stake` only when: amount parses > 0, wei <= wallet ETH (leave a little for gas,
  e.g. require amountWei <= balanceWei − 0.001 ETH or similar), and not currently sending.
- One action = one wallet request: just `deposit()` with value. No approve tx.
- On success show in `result` e.g. "Staked 1 ETH → received X rETH" and refetch balances;
  on revert/cancel show the error in `result` and keep the UI usable.

## Traps found

- `getDepositSecurityThreshold()` does NOT exist on the rETH contract (reverts). Don't call it;
  the deposit itself mints rETH regardless (simulated fine).
- Many fake "DepositContract"/"RETH"/"rETH" contracts exist from `find`; the real ones are exactly
  the two addresses above (verified by name/symbol reads and the working deposit simulation).
- Rate and amounts are all 18 decimals; rate > 1 (rETH is worth more than ETH), so received rETH
  is LESS than staked ETH — display both correctly.
- rETH balance grows after staking only via the exchange rate; the mint is immediate on deposit.
```
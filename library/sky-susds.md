# Sky savings (sUSDS: earn the Sky Savings Rate on USDS)
Also: sky, maker, makerdao, usds, susds, dai, sdai, savings, ssr, dsr, save, earn, interest, yield, rate

- USDS on Ethereum (1): `0xdC035D45d973E3EC169d2276DDab16f1e407384F`, 18 decimals.
- sUSDS on Ethereum (1): `0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD`, 18 decimals. A proxy; call this address.
  It is an ERC-4626 vault over USDS: see the ERC-4626 note for deposit, withdraw and Max.
- Deposit: `USDS.approve(sUSDS, amount)` then `sUSDS.deposit(amount, wallet)`, one batch.
- What the wallet could take out now: `sUSDS.maxWithdraw(wallet)`.
- Withdraw an amount: `sUSDS.withdraw(amount, wallet, wallet)`.
- Withdraw everything (Max): `sUSDS.redeem(shares, wallet, wallet)` with `shares = sUSDS.balanceOf(wallet)`. Not
  `withdraw(maxWithdraw)`: interest grows every second and that leaves dust behind. Keep a flag for "Max was pressed".
- Rate: `sUSDS.ssr()` is a growth factor per second, in ray (1e27), a little over 1e27. It compounds. Percent a year:
  `(Math.exp(Math.log(Number(ssr) / 1e27) * 31_536_000) - 1) * 100` (3.80 when the simple `(ssr - 1e27) * seconds`
  sum says 3.73: the simple sum is wrong).
- Any per-second rate that compounds is turned into a yearly one the same way.

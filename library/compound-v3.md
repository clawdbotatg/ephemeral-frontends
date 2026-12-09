# Compound v3 (Comet: deposit USDC and earn interest)
Also: compound, comet, lend, lending, supply, deposit, withdraw, earn, interest, yield, rate, apy, cUSDCv3

Base (8453). USDC: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (6 decimals).

Compound v3 (the USDC market, "Comet"): `0xb125E6687d4313864e53df431d5425969c15Eb2F`.
- Position: `comet.balanceOf(wallet)`, in USDC.
- Deposit: `USDC.approve(comet, amount)` then `comet.supply(address asset, uint256 amount)`.
- Withdraw: `comet.withdraw(address asset, uint256 amount)`; `maxUint256` takes everything.
- Rate: `comet.getSupplyRate(comet.getUtilization())` is per second, 18 decimals: `Number(r) / 1e18 * 31_536_000` = 0.0421 for 4.21%. Times 100 to show a percent.

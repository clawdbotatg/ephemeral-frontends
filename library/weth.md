# WETH (wrap and unwrap ETH)
Also: weth, wrap, unwrap, wrapped, ether, weth9

- WETH on Base (8453): `0x4200000000000000000000000000000000000006` (18 decimals).
- WETH on Ethereum (1): `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` (18 decimals).
- Wrap: `deposit()` payable, send the ETH as the call's value. Unwrap: `withdraw(uint256 wad)`.
- Many protocols take WETH, not ETH: wrap first, in the same batch.

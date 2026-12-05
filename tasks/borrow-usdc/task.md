Borrow USDC against ETH with Aave, on Base.

Two boxes: how much ETH to put up, how much USDC to borrow. One Borrow button does both with one signature. Show
what is put up, what is owed, and the health factor. Refuse a loan the ETH can't back. "Repay all" pays the whole
debt from the wallet's USDC and leaves nothing owed. "Take back all" returns all the ETH once nothing is owed.

Test names:
- `collateral`: ETH put up
- `debt`: USDC owed
- `health`: the health factor (a number; over 1 is safe)
- `collateral-amount`: ETH to put up
- `borrow-amount`: USDC to borrow
- `borrow`: puts up the ETH and borrows the USDC, one signature
- `repay-all`: pays the whole debt
- `withdraw-all`: takes all the ETH back
- `result`: where it says it worked, or the error

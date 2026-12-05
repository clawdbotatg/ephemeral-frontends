Find the best interest on USDC, on Base, and deposit there.

One list of places: Aave, Compound, and the biggest Morpho USDC vaults. Each row shows the name and today's yearly
rate, best rate first. Show the wallet's USDC. Tapping a row picks it: then show what the wallet has there, an amount
box, Deposit and Withdraw. Deposit and Withdraw are two buttons, both on the page together (no tabs). A Max button fills the box with everything deposited there (not the wallet's balance); withdrawing that must leave nothing behind.

Test names:
- `wallet-balance`: USDC in the wallet
- `source`: every row. Each also carries `data-id`: `aave`, `compound`, or a Morpho vault's address. Its text holds the rate ("4.21%").
- `position`: USDC the wallet has in the picked place
- `amount`, `deposit`, `withdraw`, `max`, `result`: as usual

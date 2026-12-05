Earn interest on USDC in Morpho vaults, on Base.

List the biggest USDC vaults with each one's name and yearly rate. Show the wallet's USDC. Tapping a vault picks it:
then show what the wallet has in it, an amount box, Deposit and Withdraw. Deposit and Withdraw are two buttons, both on the page together (no tabs). A Max button fills the box with everything deposited there (not the wallet's balance); withdrawing that must leave nothing behind.

Test names:
- `wallet-balance`: USDC in the wallet
- `vault`: every vault row. Each also carries `data-address="0x…"`, the vault's address. Its text holds the rate ("4.21%").
- `position`: USDC the wallet has in the picked vault
- `amount`, `deposit`, `withdraw`, `max`, `result`: as usual

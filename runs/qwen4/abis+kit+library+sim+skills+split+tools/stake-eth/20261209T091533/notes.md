# Notes: Lido ETH staking app (Ethereum mainnet)

## Addresses
- **wstETH**: `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0` — Wrapped Lido ETH token, **18 decimals** (read `decimals()` = 18). This is the only contract the app touches. No approve step needed.

## Reads (all verified on chain)
- `function balanceOf(address) view returns (uint256)` on wstETH, arg = wallet → wstETH balance, **18 decimals**.
- `function stEthPerToken() view returns (uint256)` on wstETH → live rate, **18 decimals**, ETH per 1 wstETH. Checked: `1251398161379955310` (≈1.2514 ETH per wstETH). Display as ~4 decimals.
- `function getWstETHByStETH(uint256 stETHAmount) view returns (uint256)` on wstETH → input wei of ETH, output **18-decimal** wstETH. Checked: 1 ETH → `799106176484444557` (≈0.799106). Use this for the `receive` preview — but it's a view call; alternatively compute locally with bigint: `amount * 1e18 / rate` (matches getWstETHByStETH output).
- ETH balance: plain `balance` on the wallet's chain client (no contract).

## The one user action: Stake
Exactly **one transaction**, no batch, no approve:
- **Plain ETH transfer to the wstETH contract** (`to: 0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0`, `value: amount in wei`, `data: "0x"`). The contract stakes with Lido and mints wstETH to the sender in the same call.

Simulated and confirmed working: sending 1 ETH → wallet lost 1 ETH, gained 0.799106176484444557 wstETH, and `balanceOf(WALLET)` matched.

## Traps
- **Never call Lido's `submit`** (that mints stETH, not wstETH) and **never approve anything** — staking is just sending ETH to the wstETH contract address.
- No ERC-20 approve exists for this flow; the rule "approve exact amount" doesn't apply — there is nothing to approve.
- Amount parsing: user types decimal strings ("1.5"). Parse with `parseUnits(text, 18)` from viem (rejects multiple decimal points / bad strings); never use `parseFloat`/`Number` on amounts. All math in bigint.
- Rate is 18-decimals like everything else; `formatUnits(rate, 18)` for display. Don't mix up direction: rate > 1 (wstETH is worth more ETH), so received wstETH < staked ETH.
- Validation before enabling the button: amount parses to > 0, wallet ETH balance ≥ amount (leave nothing extra; gas is paid in the same tx — if you want to be safe, require balance > amount and show an error otherwise).
- wstETH balance changes on chain only via staking/wrapping; refresh `balanceOf`, and re-read rate (`stEthPerToken` moves up slowly) after the tx lands.
- On user rejection show a short error in `data-test="result"` and leave the button usable.
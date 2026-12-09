All checks done. Notes for the app writer:

## Contracts

- **WETH on Base (chain 8453)**: `0x4200000000000000000000000000000000000006` — verified via `abi` and `read`: `symbol()` = "WETH", `decimals()` = 18. Same 18-decimals unit as ETH, so no conversion mismatch.
- Wallet address and chain come from the Safe Apps SDK (`getSafeInfo()`); never assume MetaMask or a public RPC. Read ETH balance with the viem/wagmi client the wallet's provider gives (`getBalance(address)` → wei).

## Functions used (full signatures, from the contract ABI I read)

- `function deposit() payable` — wrap. Send ETH as the call's `value`; the ETH amount **is** the wei amount. No arguments.
- `function withdraw(uint256 wad)` — unwrap. `wad` in wei (18 decimals). ETH is sent to `msg.sender`, which is the Safe itself when the Safe sends the tx (verified in simulate: wallet's ETH went up by the withdrawn amount).
- `function balanceOf(address) view returns (uint256)` — WETH balance, in wei (18 decimals).
- Also present but **not needed**: `approve`, `allowance`, `transfer` — wrap/unwrap need no approval; do not add an approve call.

## User actions (both verified in simulate)

**Wrap** — one wallet request, one call:
1. `0x4200…0006` `deposit()` with `value = amount in wei` (parsed from the input string, e.g. "1.5" → `1500000000000000000n` via `parseEther`; never Number/float).
Simulate result: works; wallet −1 ETH, `balanceOf(wallet)` = 1 ETH.

**Unwrap** — one wallet request, one call:
1. `0x4200…0006` `withdraw(wad)` with `wad = parseEther(input)`.
Simulate (deposit 1 ETH then withdraw 0.5 in a batch): works; wallet ends with 0.5 WETH and ETH back up by 0.5.

Each action is a single call, so it can go through `safeAppsSdk.tx.sendTransactions([singleCall])` — still one signature, no batch needed.

## Reads for the page

- ETH balance: wallet's native balance (wei, format with `formatEther`).
- WETH balance: `balanceOf(WALLET_ADDRESS)` (wei, format with `formatEther`).
- Refresh both after a tx lands (invalidate queries / re-read).

## Traps

- No approval required for either direction — an approve call would be wrong here.
- Amount is wei; WETH and ETH are both 18 decimals. Use `parseEther` on the raw string; reject non-numeric or ≤0 input.
- Pre-check before enabling the button: Wrap requires `amount <= ETH balance` (and > 0); Unwrap requires `amount <= WETH balance` (and > 0). Show a short error otherwise; disable buttons.
- User cancel/refusal: catch the rejection and show a short error in the `result` element; leave the app usable.
- Success/failure text goes in `data-test="result"`; numbers in `data-test="eth-balance"` and `data-test="weth-balance"` with the number first ("1.5 ETH").
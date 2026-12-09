All verified. Notes for the writer:

## Contracts

| Address | What |
|---|---|
| `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0` | Lido wstETH token on Ethereum (18 decimals, ERC-20). Staking = plain ETH transfer to it. |

Wallet address and chain id come from the Safe Apps SDK (`safeAppSdk.getSafeInfo()`), not from a connected provider.

## Reads (all checked live)

- **ETH balance**: native `balanceOf` equivalent — wagmi `useBalance` / `getBalance` for the wallet address. Unit: wei.
- **wstETH balance**: `function balanceOf(address account) view returns (uint256)` on the wstETH contract. 18 decimals.
- **Rate (ETH per 1 wstETH)**: `function stEthPerToken() view returns (uint256)` on wstETH. 18 decimals. Live value: `1251398161379955310` ≈ 1.2514 ETH per wstETH. (Rate > 1, so show ~4 decimals.)
- **Quote (wstETH for an amount of ETH)**: `function getWstETHByStETH(uint256 _stETHAmount) view returns (uint256)`. Input = ETH in wei, output = wstETH in wei (18 dec). Live check: `1e18` wei → `799106176484444557` wstETH. You may call this via `readContract`, or compute locally as `ethWei * 1e18n / rate` — both give the same number; the contract call is what I verified.

## The one user action: Stake

Exactly one transaction, no approval needed (it's native ETH, not an ERC-20):

1. **Plain ETH transfer**: send transaction `to: 0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0`, `value: ethWei` (wei as string/BigInt), `data: "0x"` (no calldata). The wstETH contract stakes with Lido and mints wstETH to the sender (the Safe) in the same call.

Simulated from the test wallet: sending 1 ETH → wallet −1 ETH, +0.799106176484444557 wstETH, and `balanceOf(wallet)` afterwards = `799106176484444557`. Works exactly as the library describes.

In the Safe Apps SDK this is a single tx: `{ to: WSTETH, value: ethWei, data: "0x" }` — no batch needed since there's only one call.

## Amount handling

- Parse the typed string yourself: split on `"."`, integer part × `10^18` + padded fraction part. Never `parseFloat`/multiplication on floats. Reject more than 18 fraction digits.
- Validate before enabling Stake: amount > 0, and `ethWei <= wallet ETH balance` (keep a small margin if you like; the exact check is the full balance is allowed, gas comes out of the remainder — safer to require `ethWei + gasBuffer <= balance`, or just `ethWei <= balance` and let a revert surface as a cancel/error).

## After the tx

Wait for the receipt (`tx.hash` → poll or SDK receipt), then show success in `result` and re-fetch ETH balance, wstETH balance, rate, and quote (invalidate react-query keys).

## Traps found

- Do **not** call Lido's stETH `submit()` — that mints stETH, not wstETH. The plain-transfer route is the verified one.
- `stEthPerToken` and all amounts are 18 decimals; wstETH balance also 18 decimals (not 8/6).
- The rate read returns ETH-per-wstETH (~1.25), so `receive = amount / rate`, not `amount × rate`.
- The wallet is a Safe contract; the "sender" of the stake is the Safe address, so wstETH lands there automatically — no `receiver` argument exists or is needed.
- If the user cancels or the Safe rejects, show a short error in `result` and leave the form intact.

## Test names mapping

- `eth-balance`: ETH balance number (wei → ETH string, e.g. "10 ETH")
- `wsteth-balance`: wstETH balance ("0.799 wstETH")
- `rate`: stEthPerToken in ETH per 1 wstETH (e.g. "1.2514 ETH")
- `amount`: text input
- `receive`: quoted wstETH from `getWstETHByStETH(ethWei)`
- `stake`: the button (disabled when input invalid/insufficient)
- `result`: success or error message element
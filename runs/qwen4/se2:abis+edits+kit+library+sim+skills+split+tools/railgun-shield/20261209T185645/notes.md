Notes for the app writer

## Addresses (checked live)
- **RailgunSmartWallet** (proxy, call this one): `0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9` — confirmed via `abi`; it has `shield`, `shieldFee()` (uint120), etc.
- **WETH (mainnet)**: `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` — `symbol()` = "WETH", 18 decimals.

## Helper (already in the kit)
Import from `~~/utils/railgun`: `newMnemonic`, `wallet(mnemonic)`, `shieldRequest(zk, token, value)`, `isMine(zk, commitment, ciphertext)`, type `Zk`. The keys/encryption cannot be written from memory — use the helper for everything.

Railgun wallet state in `localStorage`, keyed by the Safe's address:
```
const key = "railgun-wallet:" + safe.toLowerCase();
// { mnemonic: string, from: string }  (from = block number where balance scan starts)
```
Create once (with a `useEffect` guard against double creation under StrictMode); derive `zk = wallet(saved.mnemonic)`; show `zk.address` as the 0zk address (`data-test="zk-address"`). Do not render `shieldRequest` outside the button handler — it uses fresh randomness each call.

## Functions used
Reads:
- `useAccount()` — `address` (the Safe) and `chainId`; no connect button, wallet is framed.
- `client.getBalance({ address })` — ETH balance in wei; display whole ETH with `formatEther` (test `eth-balance`).
- `client.getContractEvents({ address: RAILGUN, abi, eventName: "Shield", fromBlock: BigInt(saved.from), toBlock: "latest" })` — sum `commitments[i].value` (wei, 18 dec, **already after fee**) for entries where `commitments[i].token.tokenAddress` is WETH and `isMine(zk, commitments[i], shieldCiphertext[i])`. Show as WETH (test `private-balance`). Re-scan after every shield.

Transaction (one Safe batch = one signature), ABI:
```
"function deposit() payable",
"function approve(address spender, uint256 amount) returns (bool)"
```
plus the Railgun `shield` ABI from the library (structs `Token`, `Preimage`, `Ciphertext`, `Request`).

## User action: press Shield with amount X (wei, from exact string→bigint via `parseEther`; never parseFloat)
One `sendBatch`/multicall to the Safe:
1. to WETH, `deposit()`, value = X  (wrap; verified in simulate)
2. to WETH, `approve(RAILGUN, X)`  (verified in simulate)
3. to RAILGUN, `shield([[shieldRequest(zk, WETH, X)]])`  (cannot simulate — needs the helper; write exactly as in the library notes)

After the receipt: success message in `data-test="result"`, then refresh ETH balance and re-scan Shield events for the private balance.

Pre-checks before enabling the button: amount parses to a positive bigint, amount ≤ ETH balance, wallet exists. On revert/user rejection: short error in `result`, page stays usable.

## Traps
- 0zk addresses are 127 chars, not hex — only `wallet(mnemonic).address`.
- Shield fee is 0.25%; `c.value` in events is already net of the fee.
- The event sum can't see private sends/unshields (helper limitation) — fine for this app.
- Keep `saved.from` in localStorage so a reload scans from the right block.
- Simulate result: wrap+approve of 0.1 ETH from the 10-ETH test wallet works; wallet ends holding 0.1 WETH, so the batch pattern is sound.
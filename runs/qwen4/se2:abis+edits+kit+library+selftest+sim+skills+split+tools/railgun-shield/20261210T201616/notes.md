All verified. Notes for the app writer:

```
Research notes — Railgun shield app (Ethereum mainnet)
```

**Addresses (checked with `find`/`abi`/`read`)**
- `RAILGUN` = `0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9` — PausableUpgradableProxy in front of RailgunSmartWallet (`0xd662c4b1f22aceb0beacdf3a493de6f478686a0c`). The proxy is IN USE (~2000 events/day) — call this address. (A `0x7d51...` "RAILGUN" is an unrelated RAILGUN ERC-20 token — do not use.)
- `WETH` = `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2`, 18 decimals (per library note).

**Fee**: `shieldFee()` on the proxy returns `25` (basis points = 0.25%). Library confirms: shield 1 WETH → private balance 0.9975 WETH; the `c.value` in the Shield event is already after the fee, so the private-balance scan just sums it.

**Helper (already in the kit)**: `~~/utils/railgun` exports `newMnemonic`, `wallet(mnemonic)` → `Zk { address: "0zk1…", … }`, `shieldRequest(zk, token, value)` (value = bigint in wei), `isMine(zk, commitment, ciphertext)`. Keep mnemonic + starting block in `localStorage` under key `"railgun-wallet:" + safe.toLowerCase()` as `{ mnemonic, from }`. Call `shieldRequest` only in the button handler (fresh randomness per call).

**Functions read**
- `function balanceOf(address) view returns (uint256)` on WETH — the wallet's public WETH; ETH balance comes from `getBalance` (wagmi), not a call.
- WETH `function allowance(address owner, address spender) view returns (uint256)` — optional.
- Events: `event Shield(uint256 treeNumber, uint256 startPosition, Preimage[] commitments, Ciphertext[] shieldCiphertext, uint256[] fees)` on RAILGUN — read via `getContractEvents({ address: RAILGUN, eventName: "Shield", fromBlock: BigInt(saved.from), toBlock: "latest" })`; sum `c.value` where token is WETH and `isMine(zk, c, ct)`.

**Functions sent (via Safe batch = one signature)** — `send([...])` from Scaffold-ETH (`sendBatch`), in this order:
1. `{ to: WETH, data: encodeFunctionData({ abi, functionName: "deposit" }), value: amountWei }`
2. `{ to: WETH, data: encodeFunctionData({ abi, functionName: "approve", args: [RAILGUN, amountWei] }) }`
3. `{ to: RAILGUN, data: encodeFunctionData({ abi, functionName: "shield", args: [[shieldRequest(zk, WETH, amountWei)]] }) }`

`shield` signature on chain: `function shield(((bytes32 npk, (uint8 tokenType, address tokenAddress, uint256 tokenSubID) token, uint120 value) preimage, (bytes32[3] encryptedBundle, bytes32 shieldKey) ciphertext)[] _shieldRequests)`. The kit ABI in the library note matches the proxy's verified ABI.

**Simulated (wrap + approve, both work)**: deposit 0.001 ETH → WETH balanceOf(WALLET)=1000000000000000, allowance(WALLET, RAILGUN)=1000000000000000. The shield call itself cannot be simulated without the helper; the library says to trust it as written.

**Traps**
- A `0zk` address is not hex and not 42 chars; only `wallet(mnemonic).address` is real. Show it as-is (long string; may need word-break CSS).
- Approve the exact `amountWei` — never unlimited.
- Parse user input to wei with string math only (`BigInt`, no floats); disable button if empty, invalid, or amount > ETH balance minus estimated gas.
- Scan events starting at `saved.from` (block when the wallet was created), and rescan after each successful shield to refresh the private balance.
- Private balance counts only shields this app could see; it cannot subtract private sends/unshields (helper limitation).
- If the wallet refuses/cancels, show error in `result` and stay usable; refresh numbers after success.

**data-test names**: `eth-balance`, `zk-address`, `amount`, `shield`, `private-balance`, `result`.
All verified. Notes for the app writer:

```
Railgun Shield ETH — research notes (all checked on chain)
```

**Contracts**
- WETH9: `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` — 18 decimals, `deposit() payable` wraps ETH → WETH (verified by reading; simulate confirmed wrap of 1 ETH from the Safe works).
- RailgunSmartWallet: `0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9` (PausableUpgradableProxy → logic `0xd662c4b1f22aceb0beacdf3a493de6f478686a0c`; call the proxy). Has `shield(Request[] )` (verified via abi tool). `shieldFee()` returned `25` = 25 basis points = 0.25% (fee taken from the amount; the note's `c.value` is already after the fee).

**Helper** (`src/railgun.ts`, already in kit — do not reimplement):
`newMnemonic()`, `wallet(mnemonic) → Zk { address: "0zk1…", masterPublicKey, viewPriv, viewPub }`, `shieldRequest(zk, token, value /* wei bigint */) → one Request entry`, `isMine(zk, commitment, ciphertext) → boolean`. Same mnemonic ⇒ same 0zk address. Keep mnemonic + starting block in `localStorage` under `"railgun-wallet:" + safe.toLowerCase()`, key `{ mnemonic, from: blockNumber at creation }`.

**ABI to use** (parseAbi):
```
"function deposit() payable",
"function approve(address spender, uint256 amount) returns (bool)",
"struct Token { uint8 tokenType; address tokenAddress; uint256 tokenSubID; }",
"struct Preimage { bytes32 npk; Token token; uint120 value; }",
"struct Ciphertext { bytes32[3] encryptedBundle; bytes32 shieldKey; }",
"struct Request { Preimage preimage; Ciphertext ciphertext; }",
"function shield(Request[] requests)",
"event Shield(uint256 treeNumber, uint256 startPosition, Preimage[] commitments, Ciphertext[] shieldCiphertext, uint256[] fees)"
```

**User action: Shield amount X ETH (one batch, one signature)** — simulate confirmed calls 1–2 work; call 3 is per the library notes (cannot be simulated because the request needs the helper):
1. `{ to: WETH, data: encodeFunctionData({ abi, functionName: "deposit" }), value: X_wei }`
2. `{ to: WETH, data: encodeFunctionData({ functionName: "approve", args: [RAILGUN, X_wei] }) }` — exact amount, not unlimited.
3. `{ to: RAILGUN, data: encodeFunctionData({ functionName: "shield", args: [[shieldRequest(zk, WETH, X_wei)]] }) }`
Send all three in ONE `send([...])` batch.

**Private balance** (no contract view; scan events):
`client.getContractEvents({ address: RAILGUN, abi, eventName: "Shield", fromBlock: BigInt(saved.from), toBlock: "latest" })`; for each log, for each `commitments[i]` where `shieldCiphertext[i]` exists, token is WETH and `isMine(zk, commitment, ciphertext)`: add `commitment.value` (wei, already after fee). Rescan after every successful shield.

**Parsing the typed amount** (no floats on chain): split the string on ".", validate digits only; `wei = BigInt(whole) * 10n**18n + BigInt(frac.padEnd(18,"0").slice(0,18))`; error if fraction has >18 digits.

**Pre-flight checks** (disable button / short error): amount parses to >0 wei; ETH balance (`client.getBalance({ address: safe })`, wei) ≥ amount; note the batch also needs gas, so require a small margin (e.g. amount < balance is fine, viem/Safe will fund gas — but safest to require amount ≤ balance and let user leave headroom; at minimum check amount ≤ balance and amount > 0).

**UI / test names**: `eth-balance` element holds the ETH balance number first ("1.23 ETH"); `zk-address` holds the 0zk string; `amount` the input; `shield` the button; `private-balance` holds the private WETH number first ("0.9975 WETH", 18 decimals — format with a bigint wei→string helper, no floats); `result` holds success ("Shilded") or the error text. On success: show it in `result` and refetch balance + event scan. On rejection/cancel: show short error in `result`, keep the app usable.

**Traps**
- 0zk addresses are 127 chars, not hex — only ever `wallet(mnemonic).address`.
- `shieldRequest` uses randomness: call it on button press, never during render.
- WETH decimals = 18 (verified).
- Fee is on top of nothing — it is deducted from the shielded amount (shield 1 WETH → 0.9975 private).
- Scan starts at the block saved with the mnemonic; store it when the mnemonic is created.
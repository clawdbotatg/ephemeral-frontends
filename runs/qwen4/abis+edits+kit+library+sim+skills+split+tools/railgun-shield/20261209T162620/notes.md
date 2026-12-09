Everything checks out. Notes for the app writer:

```
Research notes: Shield ETH into Railgun
```

## Contracts (Ethereum mainnet, chain 1)

- **RailgunSmartWallet**: `0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9` — proxy (verified live; implementation `0xd662c4b1…` behind it). Takes ERC-20 only; `shield` function confirmed in its ABI.
- **WETH**: `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` — 18 decimals (standard mainnet WETH).
- **Shield fee**: `shieldFee()` returned `25` (basis points) = 0.25%, taken from the amount. `shield` event carries `fees`.

## Railgun wallet (browser keypair, not the Safe)

The kit has a helper `src/railgun.ts` exporting:
- `newMnemonic()` → 12-word seed
- `wallet(mnemonic)` → `Zk { address: "0zk1…", … }` — same phrase, same address
- `shieldRequest(zk, token, value)` → one `Request` entry (value = wei bigint); uses fresh randomness, so call it only in the click handler
- `isMine(zk, commitment, ciphertext)` → ownership check on Shield events

Persist in `localStorage` under key `"railgun-wallet:" + safeAddress.toLowerCase()`: `{ mnemonic, from: blockNumberString }` where `from` is the block at wallet creation (start of the event scan). Get the current block via the wagmi client from the Safe Apps SDK provider (never a public RPC).

## ABI to use (matches the verified contract)

```ts
parseAbi([
  "function deposit() payable",
  "function approve(address spender, uint256 amount) returns (bool)",
  "struct Token { uint8 tokenType; address tokenAddress; uint256 tokenSubID; }",
  "struct Preimage { bytes32 npk; Token token; uint120 value; }",
  "struct Ciphertext { bytes32[3] encryptedBundle; bytes32 shieldKey; }",
  "struct Request { Preimage preimage; Ciphertext ciphertext; }",
  "function shield(Request[] requests)",
  "event Shield(uint256 treeNumber, uint256 startPosition, Preimage[] commitments, Ciphertext[] shieldCiphertext, uint256[] fees)",
])
```

## Reads

- `eth-balance`: `client.getBalance({ address: safe })` — wei, show as ETH.
- `zk-address`: `wallet(mnemonic).address` (127-char `0zk…`, never hex; only the helper produces it).
- `private-balance`: `client.getContractEvents({ address: RAILGUN, abi, eventName: "Shield", fromBlock: BigInt(saved.from), toBlock: "latest" })`; for each log, for each `commitments[i]`, if `token.tokenAddress` is WETH and `isMine(zk, c, shieldCiphertext[i])`, add `c.value` (wei, **already after fee**). Sum = private WETH balance. Rescan after every shield (invalidate the query).

## User action: Shield (one batch, one signature)

1. `WETH.deposit{ value: amountWei }()`
2. `WETH.approve(RAILGUN, amountWei)` — exact amount, never unlimited
3. `RAILGUN.shield([shieldRequest(zk, WETH, amountWei)])` — build the request in the click handler

Steps 1–2 simulated successfully from the wallet: wrapping 1 ETH left the wallet with 1 WETH and allowance exactly 1e18. Step 3 cannot be simulated (needs the helper for the encrypted request); the library documents this exact call pattern.

## Validation & UX (before enabling the button)

- Amount input: whole coins like "1.5"; parse with `parseEther` on a sanitized string — never `parseFloat`/`*1e18` floats.
- Disable the button when: amount empty/≤0/invalid, amount > ETH balance, or the shield request cannot be built yet.
- Show `result` on success ("Shielded X ETH") and on wallet refusal/cancel (short error, app stays usable). Refresh balances + rescan events after the tx lands.

## Test names

`data-test` on: `eth-balance` (number first in the element), `zk-address`, `amount` (input), `shield` (button), `private-balance` (number first), `result`.

## Traps

- 0zk addresses are not hex/42 chars — never fabricate one.
- `shieldRequest` randomness: call on button press, not render.
- Private balance counts shields only; the helper can't see private sends/unshields — fine for this task.
- Keep allowance exact per shield (each batch approves only its own amount).
- Wallet/network come from the Safe Apps SDK; there is no `window.ethereum`.
Research complete. Notes for the app writer:

## Notes: Railgun Shield ETH app

### Contracts (all Ethereum mainnet)

- **RailgunSmartWallet** (proxy — call this address): `0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9` — verified, runs implementation `RailgunSmartWallet` at `0xd662c4b1f22aceb0beacdf3a493de6f478686a0c`.
- **WETH**: `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` — 18 decimals. `deposit()` payable wraps ETH (verified working via simulate: 1 ETH → 1e18 WETH balance).

### On-chain facts verified with tools

- `shieldFee()` returns **25** (basis points) = **0.25%**. Shielding 1 WETH leaves 0.9975 WETH private.
- WETH is **not blocklisted**: `tokenBlocklist(WETH)` = false.
- Railgun takes ERC-20 only — ETH must be wrapped to WETH **in the same batch** (Safe multisend / one signature).

### Helper (in the kit, import as `~~/utils/railgun`)

```tsx
import { newMnemonic, wallet, shieldRequest, isMine, type Zk } from "~~/utils/railgun";
```
- `newMnemonic()` → 12-word seed. `wallet(mnemonic)` → `Zk` with `address: "0zk1…"` (127 chars, not hex). `shieldRequest(zk, token, value)` → one entry for `shield(requests)`, value = bigint smallest unit (wei for WETH). `isMine(zk, commitment, ciphertext)` filters Shield events.
- Keys go in `localStorage` under key `"railgun-wallet:" + safe.toLowerCase()` storing `{ mnemonic, from }` where `from` = block number at creation (`await client.getBlockNumber()`, client = `usePublicClient()`/wagmi).
- **Trap**: call `shieldRequest` only when the user presses the button (fresh randomness each call), never on render.
- **Trap**: never fabricate a 0zk address; only `wallet(mnemonic).address` is real.

### ABI for the shield path

```ts
parseAbi([
  "function deposit() payable",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function shield(( (bytes32 npk, (uint8 tokenType, address tokenAddress, uint256 tokenSubID) token, uint120 value) preimage, (bytes32[3] encryptedBundle, bytes32 shieldKey) ciphertext )[] _shieldRequests)",
  "event Shield(uint256 treeNumber, uint256 startPosition, (bytes32 npk, (uint8 tokenType, address tokenAddress, uint256 tokenSubID) token, uint120 value)[] commitments, (bytes32[3] encryptedBundle, bytes32 shieldKey)[] shieldCiphertext, uint256[] fees)",
])
```

### Shield flow (ONE signature — one Safe transaction batching three calls; order verified, calls 1–2 simulated OK)

1. `WETH.deposit()` with `value = amountWei` (wrap ETH).
2. `WETH.approve(0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9, amountWei)` — exact amount, never unlimited.
3. `RAILGUN.shield([shieldRequest(zk, WETH, amountWei)])`.

Use wagmi `useSendUserOperation`/Safe batch or a wallet sendTransaction to a batcher as the SDK provides; the kit notes say this goes as one batch via `sendBatch` from the kit's tx helper (`./tx`).

### Private balance (no contract call exists — scan events)

`client.getContractEvents({ address: RAILGUN, abi, eventName: "Shield", fromBlock: BigInt(saved.from), toBlock: "latest" })`; for each log, for each `commitments[i]` where `token.tokenAddress === WETH` and `isMine(zk, c, l.args.shieldCiphertext[i])`, add `c.value`. `c.value` is already after the 0.25% fee, wei (18 dec). Rescan after each shield tx lands.

### UI

- `data-test="eth-balance"`: wallet ETH balance (number first, e.g. "1.5 ETH").
- `data-test="zk-address"`: `zk.address`.
- `data-test="amount"`: amount input, whole coins string; convert with `parseEther` (never floats).
- `data-test="shield"`: button; disable + show error if amount empty/≤0, exceeds ETH balance (minus gas headroom optional), or invalid.
- `data-test="private-balance"`: WETH private balance, format as ETH (18 dec), e.g. "0.9975 WETH".
- `data-test="result"`: success message after tx receipt (refetch all numbers), or the wallet's error message on refusal/cancel.

### Traps

- 0zk address: not hex, 127 chars.
- Fee is taken from the amount (0.9975×), so don't expect private balance = amount shielded.
- The event scan counts only shields (no private sends/unshields the helper can see) — fine for this app.
- Cannot simulate the `shield` call itself (needs helper randomness); the library says trust it as written. Wrap + approve were simulated successfully; wallet kept exactly 1 WETH and the exact allowance.
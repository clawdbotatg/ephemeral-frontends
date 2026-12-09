# Railgun (private balances: shield, 0zk address)
Also: railgun, privacy, private, shield, unshield, 0zk, zk, anonymous, mixer

Railgun holds tokens privately. A user has a Railgun wallet with a `0zk…` address (127 characters). It is made
from its own seed phrase, not from the Ethereum wallet. Putting tokens in is called shielding.

- RailgunSmartWallet on Ethereum (1): `0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9` (a proxy; call this address).
- It takes ERC-20 only. For ETH: wrap to WETH (`0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2`) in the same batch.
- Shield fee: 0.25%, taken from the amount. Shield 1 WETH → the private balance is 0.9975 WETH.
- No contract call gives a private balance. The app reads `Shield` events and keeps the ones its own key opens.
- Sending privately and unshielding need a zero-knowledge proof. The helper below does NOT do them.

## The helper: `src/railgun.ts` (already in the kit)

On Scaffold-ETH it is `~~/utils/railgun`. There, `send` below is `sendBatch`, `client` is `usePublicClient()` and
`safe` is the wallet `address`.

The keys and the encryption cannot be written from memory. Use the helper for all of it.

```tsx
import { newMnemonic, wallet, shieldRequest, isMine, type Zk } from "./railgun";

newMnemonic()                      // a new 12-word seed phrase (string)
wallet(mnemonic)                   // → Zk: { address: "0zk1…", masterPublicKey, viewPriv, viewPub }. Same phrase, same wallet.
shieldRequest(zk, token, value)    // → one entry for shield(requests). value is a bigint in the token's smallest unit
isMine(zk, commitment, ciphertext) // → true if this entry of a Shield event belongs to this wallet
```

Keep the seed phrase in `localStorage` so the wallet is the same after a reload. Keep the block number it was made
at too: that is where the balance scan starts.

```tsx
const key = "railgun-wallet:" + safe.toLowerCase();
let saved = JSON.parse(localStorage.getItem(key) || "null") as { mnemonic: string; from: string } | null;
if (!saved) {
  saved = { mnemonic: newMnemonic(), from: (await client.getBlockNumber()).toString() };   // client = useClient() from "./tx"
  localStorage.setItem(key, JSON.stringify(saved));
}
const zk = wallet(saved.mnemonic);
```

## ABI

```tsx
const abi = parseAbi([
  "function deposit() payable",
  "function approve(address spender, uint256 amount) returns (bool)",
  "struct Token { uint8 tokenType; address tokenAddress; uint256 tokenSubID; }",
  "struct Preimage { bytes32 npk; Token token; uint120 value; }",
  "struct Ciphertext { bytes32[3] encryptedBundle; bytes32 shieldKey; }",
  "struct Request { Preimage preimage; Ciphertext ciphertext; }",
  "function shield(Request[] requests)",
  "event Shield(uint256 treeNumber, uint256 startPosition, Preimage[] commitments, Ciphertext[] shieldCiphertext, uint256[] fees)",
]);
```

## Shield ETH (one batch, one signature)

```tsx
await send([
  { to: WETH, data: encodeFunctionData({ abi, functionName: "deposit" }), value: amount },
  { to: WETH, data: encodeFunctionData({ abi, functionName: "approve", args: [RAILGUN, amount] }) },
  { to: RAILGUN, data: encodeFunctionData({ abi, functionName: "shield", args: [[shieldRequest(zk, WETH, amount)]] }) },
]);
```

For a token the wallet already holds, leave out the first call.

## Private balance

```tsx
const logs = await client.getContractEvents({ address: RAILGUN, abi, eventName: "Shield", fromBlock: BigInt(saved.from), toBlock: "latest" });
let sum = 0n;
for (const l of logs)
  l.args.commitments?.forEach((c, i) => {
    const ct = l.args.shieldCiphertext?.[i];
    if (ct && c.token.tokenAddress.toLowerCase() === WETH.toLowerCase() && isMine(zk, c, ct)) sum += c.value;
  });
```

`c.value` is already after the fee. Scan again after every shield. This counts what was shielded; it does not
subtract private sends or unshields (the helper cannot see those).

## Traps

- A `0zk` address is not hex and not 42 characters. Never make one up: only `wallet(mnemonic).address` is real.
- `shieldRequest` uses fresh randomness every call. Call it when the user presses the button, not on render.
- In `simulate` you cannot build a shield request (it needs the helper). Simulate the wrap and approve; trust the
  shield call above as written.

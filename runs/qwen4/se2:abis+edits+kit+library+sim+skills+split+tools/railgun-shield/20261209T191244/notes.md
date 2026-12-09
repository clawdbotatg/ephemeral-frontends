## Notes for the Railgun Shield app (mainnet, chain 1)

**Contracts (all verified by tools)**
- WETH: `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` — `symbol()` = "WETH", 18 decimals, has payable `deposit()`.
- RailgunSmartWallet (call the proxy): `0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9`. ABI confirmed: it has `shield(...)` and event `Shield(uint256 treeNumber, uint256 startPosition, Preimage[] commitments, Ciphertext[] shieldCiphertext, uint256[] fees)`. `shieldFee()` returned **25** (basis points = 0.25%); `c.value` in events is already after the fee.

**Railgun helper — already exists, do not rewrite**
Import from `~~/utils/railgun`: `newMnemonic`, `wallet`, `shieldRequest`, `isMine`, type `Zk`. The keys/encryption cannot be written from memory; use only this helper.
- `wallet(mnemonic)` → `{ address: "0zk1…", masterPublicKey, viewPriv, viewPub }`. Same phrase → same wallet.
- `shieldRequest(zk, token, value)` → one entry for `shield(requests)`; `value` is wei (18 decimals). Uses fresh randomness — **call it only when the Shield button is pressed, never during render**.

**Wallet persistence (from library notes)**
```ts
const key = "railgun-wallet:" + safe.toLowerCase(); // safe = useAccount().address
// localStorage JSON: { mnemonic: string, from: string } — from = block number at creation
// create with newMnemonic() + from = (await client.getBlockNumber()).toString() only if absent
const zk = wallet(saved.mnemonic);
```
`zk.address` is the 0zk address (127 chars, not hex). Show it as-is; never derive one by hand.

**Reads the app makes**
- ETH balance: `useBalance()` on the Safe address (wei, display /1e18).
- Private balance: no contract call. `client.getContractEvents({ address: RAILGUN, abi, eventName: "Shield", fromBlock: BigInt(saved.from), toBlock: "latest" })`, then for each log:
```ts
l.args.commitments?.forEach((c, i) => {
  const ct = l.args.shieldCiphertext?.[i];
  if (ct && c.token.tokenAddress.toLowerCase() === WETH.toLowerCase() && isMine(zk, c, ct)) sum += c.value;
});
```
`c.value` is wei, already net of fee. Rescan after every shield; show `sum` wei (this is what was shielded; it cannot subtract private sends/unshields).

**Shield flow — one batch, one wallet signature (use `sendBatch`)**
```ts
await sendBatch([
  { to: WETH, data: encodeFunctionData({ abi, functionName: "deposit" }), value: amount }, // amount wei
  { to: WETH, data: encodeFunctionData({ abi, functionName: "approve", args: [RAILGUN, amount] }) },
  { to: RAILGUN, data: encodeFunctionData({ abi, functionName: "shield", args: [[shieldRequest(zk, WETH, amount)]] }) },
]);
```
ABI needed for encoding (structs confirmed on the proxy):
```
function deposit() payable
function approve(address spender, uint256 amount) returns (bool)
struct Token { uint8 tokenType; address tokenAddress; uint256 tokenSubID; }
struct Preimage { bytes32 npk; Token token; uint120 value; }
struct Ciphertext { bytes32[3] encryptedBundle; bytes32 shieldKey; }
struct Request { Preimage preimage; Ciphertext ciphertext; }
function shield(Request[] requests)
event Shield(uint256 treeNumber, uint256 startPosition, Preimage[] commitments, Ciphertext[] shieldCiphertext, uint256[] fees)
```
Note: approve is an ERC-20 approve on WETH (the token ABI), the other calls above.

**Simulated (works, verified)**
Given 10 ETH wallet, 1 ETH amount: `WETH.deposit{value: 1e18}` then `WETH.approve(RAILGUN, 1e18)` both succeed; afterwards `balanceOf(WALLET)` = 1e18 and `allowance(WALLET, RAILGUN)` = 1e18. The `shield` call itself cannot be simulated (needs the helper's request); the library notes say trust it as written.

**Traps**
- Amount parsing: user types "1.5" → wei = BigInt integer math only, e.g. `BigInt(whole) * 10n**18n + BigInt(frac padded to 18)`. Never `parseFloat`/`Number` an amount.
- Disable Shield when: amount empty/≤0, more than ETH balance, or wallet still initializing.
- WETH approve exact amount only (rule 4) — the batch approves exactly `amount`.
- Cancel/refusal: catch, show short error in `result`, keep UI usable.
- After success: show success message in `result` and refetch events + balances.

**Test names**
`eth-balance` (number first in element), `zk-address`, `amount` (input), `shield` (button), `private-balance` (WETH wei → display 18 decimals), `result` (success/error text).
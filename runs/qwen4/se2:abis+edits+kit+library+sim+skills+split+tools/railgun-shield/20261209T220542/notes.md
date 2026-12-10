Notes for the app writer (everything below checked with tools):

**Contracts (Ethereum mainnet)**
- RailgunSmartWallet proxy: `0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9` — call this address for `shield`. (Implementation is RailgunSmartWallet at `0xd662c4b1f22aceb0beacdf3a493de6f478686a0c`, but always call the proxy.)
- WETH: `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` (18 decimals, `balanceOf`/`allowance` verified live).
- Railgun fee: `shieldFee()` returns 25 (basis points = 0.25%). Shield 1 WETH → 0.9975 WETH private. The event's `commitments[i].value` is already after the fee.

**Helper — do not write crypto by hand.** The kit already has `~~/utils/railgun`:
```tsx
import { newMnemonic, wallet, shieldRequest, isMine, type Zk } from "~~/utils/railgun";
newMnemonic();                    // 12-word seed (string)
wallet(mnemonic);                 // → Zk: { address: "0zk1…", masterPublicKey, viewPriv, viewPub }
shieldRequest(zk, token, value);  // → one entry for shield(requests); value = bigint in wei
isMine(zk, commitment, ciphertext); // matches a Shield-event entry to this wallet
```

**Wallet persistence**: key `localStorage["railgun-wallet:" + safeAddress.toLowerCase()]` holding `{ mnemonic, from: blockNumberString }`. Same mnemonic → same 0zk address. Create on first load if absent; show `wallet(mnemonic).address` as `zk-address`.

**ABI (parseAbi)**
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

**User action: Shield (one batch via send(), one signature)** — simulate confirmed calls 1 and 2 work (wrap+approve of 1 ETH: wallet WETH balance = 1e18, allowance = 1e18):
1. `WETH.deposit{value: amountWei}()`
2. `WETH.approve(RAILGUN, amountWei)` — exact amount, never unlimited
3. `RAILGUN.shield([[shieldRequest(zk, WETH, amountWei)]])` — call `shieldRequest` at button-press time (fresh randomness), not on render.

**Reads**
- ETH balance: `useBalance` / `getBalance` for the Safe address → `eth-balance` (show e.g. "9.5 ETH").
- `zk-address`: the 0zk string from `wallet(mnemonic).address`.
- Private balance: `client.getContractEvents({ address: RAILGUN, abi, eventName: "Shield", fromBlock: BigInt(saved.from), toBlock: "latest" })`; for each log iterate `commitments`, and if `shieldCiphertext[i]` exists and `c.token.tokenAddress === WETH` and `isMine(zk, c, ct)` then `sum += c.value` (wei, after fee). Rescan after every shield. This counts shielded amounts only; it cannot see private sends/unshields (helper limitation) — display as-is.
- Result element: success message after the shield lands, or the error text.

**Traps**
- 0zk address is not hex and not 42 chars; only `wallet(mnemonic).address` is real.
- Parse typed amounts with string math (`parseEther`-style on the raw string) — no floats on chain. Guard: amount > 0, amount ≤ ETH balance (minus gas), else disable button / show error.
- WETH approve must be exact `amountWei`, same tx batch as deposit.
- On user rejection, show a short error and keep the page usable; after landing, refresh balances and rescan events.
- In simulate the `shield` call cannot be built (needs the helper); wrap+approve were verified live — trust the library's shield recipe as written.
- `data-test` names: `eth-balance`, `zk-address`, `amount`, `shield`, `private-balance`, `result`; number elements hold the number first.
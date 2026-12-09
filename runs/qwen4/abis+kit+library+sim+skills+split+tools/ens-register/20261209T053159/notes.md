## Research notes: ENS name registration app

### Protocol (from library + verified on chain)
This is **ENS v2** on Ethereum mainnet. The old `ETHRegistrarController` flow does **not** exist. Names are paid in **USDC (6 decimals)**, not ETH. `label` = name without ".eth", must be ≥3 chars. `duration` for one year = `31536000n` seconds (`365*24*60*60`).

### Addresses (all read from contracts)
| Contract | Address |
|---|---|
| ETHRegistrar | `0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81` |
| VerifiableFactory (deploys the name's resolver proxy) | `0x77510ba162dfeA3d8989E3f0928a691B345730D2` |
| PermissionedResolver implementation | `0x565b0F456a04Ac9b48758190e90030623Cff57C5` |
| ReverseRegistrar | `0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb` |
| Universal resolver (read primary name) | `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` |
| USDC | `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` |

### Functions (verified via `read`/`abi`)
Reads:
- `isAvailable(string label) view returns (bool)` on registrar — confirmed `true` for "mytestname123".
- `getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)` — returned `[8000021, 0]` for mytestname123 → **8.000021 USDC** (6 decimals). Price = base + premium. **Reverts for a taken name** — only call after `isAvailable` is true.
- `MIN_COMMITMENT_AGE() view returns (uint64)` — returns **60** seconds.
- `predictProxyAddress(address deployer, uint256 salt) view returns (address)` on factory — confirmed.
- Primary name: `reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)` on universal resolver, call with `(wallet, 60)`; `""` primary (or revert) ⇒ show "none".
- USDC `balanceOf(address) view returns (uint256)`, 6 decimals.

Sends:
- `commit(bytes32 commitment)` on registrar.
- `makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)` — pass `subregistry = 0x0` and `referrer = 0x0`.
- `approve(address,uint256)` on USDC.
- `deployProxy(address implementation, uint256 salt, bytes data)` on factory.
- `register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)` on registrar.
- `setName(string name) returns (bytes32)` on reverse registrar, with full name `"label.eth"`.
- PermissionedResolver `initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)` with `roleBitmap = 0xfff...f` (256 bits) and `setAddress(bytes name, uint256 coinType, bytes addressBytes)` inside `calls` (coinType 60 = ETH). `dnsName` = DNS wire form: `concat([numberToHex(labelBytes.length,{size:1}), toHex(label), "0x03", toHex("eth"), "0x00"])`.

### User actions
**Check name (as user types / on blur):** `isAvailable(label)`; if true then `getRegisterPrice(label, 31536000, USDC)` → price = base+premium in USDC units.

**Start (one tx):** generate random 32-byte `secret` + random `salt` (save with label/resolver in `localStorage`); `resolver = predictProxyAddress(wallet, salt)`; `commitment = makeCommitment(label, wallet, secret, 0x0, resolver, 31536000, 0x0)`; send `commit(commitment)`. Then wait `MIN_COMMITMENT_AGE()` + 3 s before enabling Finish; show a progress bar counting down.

**Finish (one batched tx — simulated OK in this order, only failing on the deliberately-faked commitment/age):**
1. `USDC.approve(registrar, price)` (exact price, checked ≥ balance beforehand)
2. `factory.deployProxy(RESOLVER_IMPL, salt, initialize+setAddress init)`
3. `registrar.register(label, wallet, secret, 0x0, resolver, 31536000, USDC, 0x0)` — `resolver` must equal the one committed at Start.
4. `reverseRegistrar.setName("label.eth")`

After: invalidate queries (price, isAvailable, primary name).

### Traps
- Commitment must match `makeCommitment` exactly; a wrong faked commitment reverts register with custom error `0x0cb9df3f` (carries commitment + commitTime). Register before 60 s of commitment age fails the same way — the wait is mandatory.
- `deployProxy` with empty `data` works (simulated); with data it must be valid encoder output.
- "WALLET" placeholder in simulate *reads* wasn't substituted (invalid params) — in the app use the real safe address from the Safe Apps SDK; library confirms universal `reverse` works.
- Never say "not available" — say "taken". Never call price for a taken name (revert).
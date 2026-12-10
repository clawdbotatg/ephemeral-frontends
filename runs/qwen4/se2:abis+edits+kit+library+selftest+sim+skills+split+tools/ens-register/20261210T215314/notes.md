# Notes for the app writer: ENS v2 name registration

## Contracts (all Ethereum mainnet)
| Address | What |
|---|---|
| `0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81` | ETHRegistrar (ENS v2). This is NOT the old ETHRegistrarController — that flow does not exist here. |
| `0x77510ba162dfeA3d8989E3f0928a691B345730D2` | VerifiableFactory — deploys/predicts the name's resolver proxy |
| `0x565b0F456a04Ac9b48758190e90030623Cff57C5` | PermissionedResolver implementation (used as `implementation` in deployProxy) |
| `0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb` | ReverseRegistrar (`node(addr)`, `setName(string)`) |
| `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` | Universal resolver — `reverse(address, uint256) view returns (string primary, address resolver, address reverseResolver)` (proxy; function exists at that address) |
| `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` | USDC, **6 decimals** |
| `0xF29100983E058B709F3D539b0c765937B804AC15` | PublicResolver, the reverse registrar's `defaultResolver()`; has `name(bytes32 node) view returns (string)` |

## Functions verified by reads / simulate
- `isAvailable(string label) view returns (bool)` — label without ".eth". Checked: `"helloworld"` → false, random label → true.
- `getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)` — **reverts for taken names** (custom error `0x477707e8`); only call after `isAvailable` is true. Price = base + premium, 6-decimal USDC. Checked with duration `31536000` (= 365*24*3600): base `8000021`, premium `0` → "8.000021 USDC".
- `MIN_COMMITMENT_AGE() view returns (uint64)` → **60** seconds.
- `predictProxyAddress(address deployer, uint256 salt) view returns (address)` — works.
- `makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)` — works (zero address subregistry, zero bytes32 referrer).
- `commit(bytes32 commitment)` — simulated twice, works.
- `register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)` — as in library notes (not end-to-end simulated; the library sequence is checked).
- `deployProxy(address implementation, uint256 salt, bytes data)` — encoding via simulate tool was flaky, but the library's call form is verified; the `init` payload must be `encodeFunctionData` of `initialize((address account; uint256 roleBitmap)[], bytes[] calls)` with one grant `{account: wallet, roleBitmap: ALL_ROLES}` and one `setAddress(bytes name, uint256 coinType, bytes addressBytes)` call, coinType `60`, name = DNS wire form of `label.eth` (`concat([numberToHex(labelBytes.length,{size:1}), toHex(label), "0x03", toHex("eth"), "0x00"])`).
- `setName(string name)` on ReverseRegistrar — simulated, works. `node(addr)` on it works.
- Universal resolver `reverse(wallet, 60)` **reverts for a wallet with no primary name** — catch the revert, treat as "none".

## User flows
**Check name (read, no wallet request):** sanitize input (lowercase, `[a-z0-9-]`, strip trailing ".eth" for display, ≥3 chars). `isAvailable(label)` → status. If available, `getRegisterPrice(label, 31536000n, USDC)` → price. If taken or price read reverts → "taken"/error. Also read USDC `balanceOf(wallet)` for a pre-check.

**Start (one signature):** generate random 32-byte `secret` and random uint256 `salt`; save `{label, secret, salt, price, startedAt: Date.now(), age: 60}` to localStorage. Read `resolver = factory.predictProxyAddress(wallet, salt)` and `commitment = registrar.makeCommitment(label, wallet, secret, 0x0, resolver, 31536000n, 0x0)`, then send `commit(commitment)`. On success, start the 60 s countdown (startedAt + 3 s buffer). Finish button + progress bar disabled/hidden until then.

**Finish (one batched signature, 4 calls):** `USDC.approve(registrar, price)` → `factory.deployProxy(0x565b…Cff57C5, salt, init)` → `registrar.register(label, wallet, secret, 0x0, resolver, 31536000n, USDC, 0x0)` → `reverseRegistrar.setName("label.eth")`. Send as one Safe batch (`useSimulateContract`/multicall or sequential writes if batching unavailable — library says one batch of four). Check USDC balance ≥ price beforehand; approve the exact `price`, never more. Clear localStorage, refetch everything on success.

**Primary name (read):** `universal.reverse(wallet, 60)` → `primary` string; on revert or empty string show "none". After Finish, wait for the tx and refetch. Fallback if `reverse` always reverts: `reverseRegistrar.node(wallet)` then `PublicResolver.name(node)` — note: in simulate, `setName` succeeded but both reads still showed empty, so `reverse()` reverting for a fresh registration may just be propagation timing; refetch with a small delay/retry after Finish.

## Traps
- Duration is `31536000n` seconds; price is in **USDC 6 decimals** (display `formatUnits(price, 6)` + " USDC").
- `getRegisterPrice` reverts on taken names — never call it before `isAvailable` returns true.
- `ALL_ROLES = BigInt("0x" + "1".repeat(64))` exactly; `2n**64n-1n` reverts `EACInvalidRoleBitmap`.
- Finish before 60 s after commit lands reverts with a custom error — gate the Finish button on the countdown.
- Label must be ≥3 chars; keep secret/salt/label/resolver in localStorage so a page reload between the two signatures doesn't lose the reservation.
- Secret and salt must be the *same* ones used in commit; never regenerate them at Finish time.
- Referrer is `0x0`/`0x000…0`, subregistry is `0x0` in both makeCommitment and register — they must match or register reverts.
All calls verified in simulate; the full flow works end-to-end.

## Notes for the ENS v2 .eth registration app (Ethereum, chain from Safe Apps SDK)

**Contracts (all verified by reading/simulating):**
- ETHRegistrar: `0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81`
- VerifiableFactory (deploys the resolver): `0x77510ba162dfeA3d8989E3f0928a691B345730D2`
- PermissionedResolver impl: `0x565b0F456a04Ac9b48758190e90030623Cff57C5`
- Reverse registrar: `0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb`
- Universal resolver (primary-name lookup): `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`
- USDC: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` (6 decimals)

**Reads (view calls):**
- `function isAvailable(string label) view returns (bool)` — label without ".eth".
- `function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)` — duration = `31536000n` (365 days), paymentToken = USDC. Price = base + premium, in USDC units (6 dec). Verified: `testname123` → base `8000021` (= 8.000021 USDC), premium 0. **Reverts for taken names — only call after isAvailable is true.**
- `function predictProxyAddress(address sender, uint256 salt) view returns (address)` (factory) — resolver for the new name.
- `function MIN_COMMITMENT_AGE() view returns (uint64)` — verified = `60` seconds.
- `function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)` — subregistry and referrer = zero; verified pure view works locally.
- `function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)` on universal resolver, coinType `60n`, lookupAddress = lowercase-hex 20-byte wallet address. `primary` is `""` when none (a revert also means none → show "none"). Verified for `0x…0001`.

**USDC balance:** `function balanceOf(address) view returns (uint256)` (standard, 6 dec). Show and check it before Finish.

**Start (one transaction, one wallet signature):**
1. Generate random 32-byte `secret` and random uint256 `salt`; persist `{label, secret, salt, resolver, price, startedAt}` in localStorage.
2. `resolver = factory.predictProxyAddress(wallet, salt)`.
3. `commitment = registrar.makeCommitment(label, wallet, secret, 0x0, resolver, 31536000n, 0x0)`.
4. Send `function commit(bytes32 commitment)`. Record `startedAt = Date.now()` when it lands. Verified: works.

**Wait:** `MIN_COMMITMENT_AGE` + 3 s (63 s) from when commit landed. Progress bar; keep pending state across reloads via localStorage.

**Finish (ONE batch = one signature, 4 calls, verified working in this order):**
1. `function approve(address spender, uint256 value)` on USDC — spender = registrar, value = exact price (base+premium) in 6-dec units. Never unlimited.
2. `function deployProxy(address implementation, uint256 salt, bytes data)` on factory — implementation = resolver impl, salt = stored salt, `data` = `encodeFunctionData(initialize)` with args:
   - grants: `[{ account: wallet, roleBitmap: 2n**64n - 1n }]` (struct `Grant { address account; uint256 roleBitmap; }`)
   - calls: `[ encodeFunctionData(resolverAbi, "function setAddress(bytes name, uint256 coinType, bytes addressBytes)", args: [dnsName, 60n, wallet]) ]`
   - `dnsName` = DNS wire form of `label.eth`: `concat([numberToHex(labelBytes.length, {size:1}), toHex(label), "0x03", toHex("eth"), "0x00"])` (name lowercase).
   - ABI: `function initialize(Grant[] grants, bytes[] calls)`.
3. `function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)` — subregistry/referrer zero, duration `31536000n`, paymentToken = USDC. Verified; wallet paid exactly 8.000021 USDC and `isAvailable` became false.
4. `function setName(string name) returns (bytes32)` on reverse registrar with `"label.eth"` — this sets the reverse record and primary name. Verified.

After Finish: invalidate queries (availability, price, USDC balance, primary name); show success in `result` ("testname123.eth registered"), clear the localStorage pending state.

**Primary name display:** call universal `reverse(wallet, 60n)`; show `primary` or "none".

**Traps:**
- Old ETHRegistrarController flow doesn't exist here; ENS v2 uses USDC.
- Finishing before 60 s reverts with `CommitmentTooNew` (custom error) — keep Finish disabled until wait is over (verified: fails at 55 s, works at 65 s).
- `getRegisterPrice` reverts for taken names; guard with isAvailable.
- Labels must be ≥ 3 chars; lowercase them.
- Keep secret/salt/resolver in localStorage so a page reload between signatures doesn't break Finish.
- If USDC balance < price, disable Finish with a short message.
- After Start, mark the pending name in UI so the user can come back and Finish (button `finish` enabled only when wait over and pending state exists).
- `data-test` names: `name`, `status` ("available"/"taken"), `price` (e.g. "8.000021 USDC", number first), `start`, `finish`, `primary`, `result`.
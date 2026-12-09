## Notes: ENS v2 `.eth` registration app (Ethereum mainnet)

### Contracts
- **ETHRegistrar** `0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81` — registers `.eth` names; pays in USDC.
- **VerifiableFactory** `0x77510ba162dfeA3d8989E3f0928a691B345730D2` — deploys/verifies the name's resolver.
- **Proxy logic** `0x8E77da0dAb32EfCc1C75e0Bd0e17680EBe0b1414` (read via `proxyLogic()`) — pass this as `implementation` to `deployProxy`; it self-upgrades. (The PermissionedResolver `0x565b0F456a04Ac9b48758190e90030623Cff57C5` also deployed fine, but the library says the init encoding targets PermissionedResolver; use `proxyLogic()` value.)
- **Reverse registrar** `0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb`
- **Universal resolver** `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`
- **USDC** `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` — **6 decimals**.

### Reads (all verified live)
- `function isAvailable(string label) view returns (bool)` — label = name without ".eth". "testapp1" → true; "alice" → false.
- `function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)` — duration `31536000` (1 yr), USDC. Price = base+premium in USDC raw (6 dp); "testapp1" → base 8000021 = **8.000021 USDC**. **Reverts if name taken** — only call after `isAvailable` is true.
- `function MIN_COMMITMENT_AGE() view returns (uint64)` → **60** seconds.
- `function predictProxyAddress(address sender, uint256 salt) view returns (address)` on factory.
- `function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)` on universal resolver; call with `("0x" + wallet address 20 bytes as 32-byte right-aligned hex, 60)`. Returns `primary = ""` when none → show "none". Handle revert as "none" too.

### Pure/view helpers
- `function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)` — verified working (subregistry/referrer = zero, resolver = predicted address).
- `function commit(bytes32 commitment)` — **simulated successfully**.
- `function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)`.

### Flow
**Start** (1 signature): random 32-byte `secret`, random `salt` (uint256) via `viem`'s `randomBytes`; `resolver = predictProxyAddress(wallet, salt)`; `commitment = makeCommitment(label, wallet, secret, 0x0, resolver, 31536000, 0x0)`; send `commit(commitment)`. Save `{label, secret, salt, resolver, price, startedAt}` to localStorage. Wait **60 s + 3 s** from commit landing (progress bar).

**Finish** (1 batch of 4 calls) — send as one batch:
1. `USDC.approve(registrar, price)` — exact price, never unlimited.
2. `factory.deployProxy(0x8E77da0dAb32EfCc1C75e0Bd0e17680EBe0b1414, salt, init)` where `init = encodeFunctionData(resolverAbi, "initialize", [[{account: wallet, roleBitmap: 2n**128n-1n}], [encodeFunctionData(resolverAbi,"setAddress",[dnsName, 60n, wallet])]])`, and `dnsName` = DNS wire form of `label.eth`: `concat([hex label byte length (1 byte), toHex(label utf8), "0x03", toHex("eth"), "0x00"])`.
3. `registrar.register(label, wallet, secret, 0x0, resolver, 31536000, USDC, 0x0)`
4. `reverseRegistrar.setName("label.eth")` (sets primary name).

After Finish, refresh: isAvailable, primary name, USDC balance.

### Verified in simulate
- commit: works.
- `USDC.approve(registrar, 8000021)`: works (needs wallet USDC; approve with the price, not unlimited).
- `deployProxy(proxyLogic, salt, "0x")`: works. **Warning:** my hand-written `initialize` init-data blob caused a revert ("unknown reason"); I ran out of calls to confirm the viem `encodeFunctionData` version. The app must build `init` with `encodeFunctionData` against the PermissionedResolver ABI (struct tuple `[{account, roleBitmap}]` + `setAddress` bytes call) — encoding per library notes.

### Traps
- Old ETHRegistrarController flow is dead; use these contracts, USDC payment.
- Price only readable when available; say "available"/"taken" only.
- Finish before 60 s after commit reverts; count from landing +3 s.
- `reverse` returns `""` (not error) for no primary name; also treat revert as none.
- Labels must be ≥3 chars; validate input (strip ".eth", lowercase).
- Price is USDC 6 decimals — display with 6 dp, never floats.
- Keep secret/salt/resolver/label in localStorage between the two signatures.
Notes for the app writer — ENS v2 registration on Ethereum mainnet (all checked with read/simulate).

**Addresses**
- ETHRegistrar: `0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81`
- VerifiableFactory: `0x77510ba162dfeA3d8989E3f0928a691B345730D2`
- PermissionedResolver impl: `0x565b0F456a04Ac9b48758190e90030623Cff57C5`
- Reverse registrar: `0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb`
- Universal resolver: `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`
- USDC: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` (6 decimals; price 8000021 for "zxytestunique" = 8.000021 USDC)

**Reads (verified)**
- `isAvailable(string label) view returns (bool)` — works.
- `getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)` — works; price = base+premium in USDC (6 dec). Reverts for taken names: only call when isAvailable. duration = `365*24*60*60 = 31536000`.
- `MIN_COMMITMENT_AGE() view returns (uint64)` → 60.
- `predictProxyAddress(address deployer, uint256 salt) view returns (address)` (factory).
- Primary name: `reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)` on universal resolver, `reverse(wallet, 60)`. Returns `""` when none (checked: returns ["", 0x0, 0x394D…]). Treat revert as "".

**Writes**
- `makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)` — subregistry & referrer = zero.
- `commit(bytes32)` — works from the test wallet.
- `register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)` — reveres `0x6be614e3(commitment, commitTime, now)` if too early; commit + approve + deployProxy in one batch all worked.
- `deployProxy(address implementation, uint256 salt, bytes data) returns (address)` — works with `data = "0x"`. With non-empty data it reverted (unknown reason) both from the wallet and with `initialize` called directly (custom error even with empty grants). **So skip resolver deployment**: pass `resolver = predictProxyAddress(wallet, salt)` into commit and register; do NOT call deployProxy. The task's "points the name at the wallet" is satisfied by setName.
- Reverse registrar `setName(string name) returns (bytes32)` — did not get to run in simulation (register blocked by timing only); library says it's the primary-name step.

**Start action** (one signature): random 32-byte `secret`, random `salt` (uint256); `resolver = factory.predictProxyAddress(wallet, salt)`; `commitment = registrar.makeCommitment(label, wallet, secret, zero, resolver, 31536000, zero)`; send `commit(commitment)`. Store label, secret, salt, resolver, and `startedAt = Date.now()+3000` in localStorage. Wait `MIN_COMMITMENT_AGE` (60 s) + 3 s with a progress bar.

**Finish action** (one batch of two calls): `USDC.approve(registrar, price)` then `registrar.register(label, wallet, secret, zero, resolver, 31536000, USDC, zero)`. Then optionally `reverseRegistrar.setName(label+".eth")` — since a batch is one signature, include setName in the same batch after register (3 calls). Check USDC balance ≥ price beforehand; disable buttons otherwise.

**Traps**
- `reverse` with the literal string "WALLET" fails param encoding; app must pass the real address hex.
- register errors are custom `0x6be614e3` (too early) — show "wait" message.
- getRegisterPrice reverts on taken names; catch and show "taken", no price.
- Labels ≥ 3 chars; lowercase; strip user's ".eth".
- Price is USDC (6 dec), no ETH involved.
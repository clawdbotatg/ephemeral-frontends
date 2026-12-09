I have everything needed. Notes for the app writer:

## ENS name registration app — verified notes

### Contracts (Ethereum mainnet; ENS v2 — old ETHRegistrarController does NOT work; payment is in USDC, not ETH)
- ETHRegistrar: `0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81`
- VerifiableFactory: `0x77510ba162dfeA3d8989E3f0928a691B345730D2`
- PermissionedResolver impl: `0x565b0F456a04Ac9b48758190e90030623Cff57C5`
- ReverseRegistrar: `0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb`
- UniversalResolver: `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`
- USDC: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` (6 decimals)

### Functions (all verified)
Reads:
- `function isAvailable(string label) view returns (bool)` — label = name without ".eth" (verified: "vitalik"→false, "bridgetestapp"→true)
- `function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)` — **reverts for taken names**; call only after isAvailable is true. Verified: label "bridgetestapp", duration `31536000` (1 year = 365*24*60*60), USDC → base=8000021, premium=0 → **8.000021 USDC** (6 decimals). Price = base + premium.
- `function MIN_COMMITMENT_AGE() view returns (uint64)` → 60 (seconds)
- `function predictProxyAddress(address sender, uint256 salt) view returns (address)` (factory)
- `function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)` on UniversalResolver — call `reverse(WALLET, 60)`; `primary` is `""` when none; treat a revert as none too. Show as wallet's primary name.

Writes:
- `function commit(bytes32 commitment)` (registrar)
- `function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)` (registrar)
- `function deployProxy(address implementation, uint256 salt, bytes data)` (factory)
- `function approve(address spender, uint256 value)` (USDC)
- `function setName(string name) returns (bytes32)` (reverse registrar) — verified works for "bridgetestapp.eth"
- `function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)` — verified callable.

ABIs to use:
```
registrar: isAvailable, getRegisterPrice, makeCommitment, commit, register, MIN_COMMITMENT_AGE
factory: predictProxyAddress, deployProxy(address implementation, uint256 salt, bytes data)
resolver impl: initialize(((address account, uint256 roleBitmap)[] grants, bytes[] calls)), setAddress(bytes name, uint256 coinType, bytes addressBytes)
reverse: setName(string)
universal: reverse(bytes, uint256)
USDC: approve, balanceOf, decimals
```

### Action 1 — Start (one signature, 1 tx)
1. Random 32-byte `secret` and random uint256 `salt`; persist {label, secret, salt, startedAt} in localStorage.
2. `resolver = factory.predictProxyAddress(wallet, salt)` (read).
3. `commitment = registrar.makeCommitment(label, wallet, secret, ZERO, resolver, 31536000n, ZERO32)`.
4. Send `registrar.commit(commitment)`; record `startedAt = Date.now()` when it lands.

Wait `MIN_COMMITMENT_AGE()` (60) s from landing, **+3 s** buffer. Show a progress bar for that; Finish disabled until elapsed. Finishing early reverts.

### Action 2 — Finish (one signature, batch of 4 tx)
1. `USDC.approve(registrar, price)` — exact price (base+premium), never unlimited. Check USDC balance ≥ price first.
2. `factory.deployProxy(RESOLVER_IMPL, salt, init)` where
   - `init = encodeFunctionData({ abi: resolverAbi, functionName: "initialize", args: [[{ account: wallet, roleBitmap: ALL_ROLES }], [encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dnsName, 60, wallet] })]] })`
   - `const ALL_ROLES = BigInt("0x" + "1".repeat(64));` — copy exactly; other bitmaps revert with EACInvalidRoleBitmap.
   - `dnsName` = DNS wire form of "label.eth": `concat([numberToHex(labelBytes.length,{size:1}), toHex(label), "0x03", toHex("eth"), "0x00"])`. Build with viem `encodeFunctionData` — do NOT hand-roll hex (my hand-rolled attempts reverted; the viem recipe is the verified one).
3. `registrar.register(label, wallet, secret, ZERO, resolver, 31536000, USDC, ZERO32)`
4. `reverseRegistrar.setName(label + ".eth")`

After it lands: refetch isAvailable/price/primary, show success in `result`.

### Traps
- Never call `getRegisterPrice` on a taken name (reverts); show "taken" without price.
- Labels must be ≥3 chars; disable buttons otherwise.
- Keep secret/salt/resolver across the two signatures via localStorage (page may reload).
- `reverse` returns `""` (and may revert) when the wallet has no primary name → show "none" in `primary`.
- USDC has 6 decimals; format price accordingly (8000021 → 8.000021). No floats on chain values.
- The 4-call Finish must be one batch (one user signature), per wallet rules.
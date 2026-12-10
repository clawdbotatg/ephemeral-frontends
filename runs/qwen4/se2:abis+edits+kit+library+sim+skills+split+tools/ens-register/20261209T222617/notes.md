I have everything needed from the library and verified reads. The `deployProxy` init-data can't be hand-built in simulate (nested bytes), but the library documents that exact batch and it's the ENS v2 flow. Here are the notes.

```notes
# ENS v2 — register a .eth name (Ethereum mainnet)

## Contracts (all verified/checked)
- ETHRegistrar `0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81` — the name registrar.
- VerifiableFactory `0x77510ba162dfeA3d8989E3f0928a691B345730D2` — deploys the name's resolver.
- PermissionedResolver impl `0x565b0F456a04Ac9b48758190e90030623Cff57C5` — implementation for deployProxy.
- Reverse registrar `0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb` — `setName` sets the reverse record / primary name.
- Universal resolver `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` — `reverse` reads the current primary name.
- USDC `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` — 6 decimals. Payment token for registration.

## ABIs
registrar: `isAvailable(string) returns(bool)`, `getRegisterPrice(string label, uint64 duration, address paymentToken) returns(uint256 base, uint256 premium)`, `makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns(bytes32)`, `commit(bytes32)`, `register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns(uint256)`, `MIN_COMMITMENT_AGE() returns(uint64)`.
factory: `predictProxyAddress(address,uint256) returns(address)`, `deployProxy(address implementation, uint256 salt, bytes data) returns(address)`.
resolver impl: `initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)`, `setAddress(bytes name, uint256 coinType, bytes addressBytes)`.
reverse registrar: `setName(string name) returns(bytes32)`.
universal resolver: `reverse(bytes lookupAddress, uint256 coinType) returns(string primary, address resolver, address reverseResolver)`.

## Constants / units
- `label` = the name WITHOUT ".eth". Minimum 3 characters.
- `duration` = `365n * 24n * 60n * 60n` = 31536000 (uint64), one year.
- Price = `base + premium` in USDC 6-decimals (e.g. base 8000021 = 8.000021 USDC). Display / USDC whole-units: divide by 1e6.
- `MIN_COMMITMENT_AGE()` = 60 seconds (confirmed). Commitment must age ≥60s (app should wait ~63s to be safe).
- `secret` = random bytes32; `salt` = random uint256. Keep both + `label` + `resolver` in localStorage until Finish.
- `subregistry` = `0x0000…0000` (zero address). `referrer` = `0x00…00` (zeroHash).
- `ALL_ROLES = BigInt("0x" + "1".repeat(64));` — copy EXACTLY (hex digit 1 written 64 times). NOT `2n**64n-1n`; that reverts with `EACInvalidRoleBitmap`.
- coinType 60 = ETH.
- dnsName (wire form of "label.eth") = `concat([numberToHex(labelBytes.length, {size:1}), toHex(label), "0x03", toHex("eth"), "0x00"])` where labelBytes = `toBytes(label, {size:false})`.

## Reads the app makes
- Availability: `registrar.isAvailable(label)` → bool.
- Price: ONLY if available: `registrar.getRegisterPrice(label, duration, USDC)` → base, premium (USDC 6-dec). `getRegisterPrice` REVERTS for a taken name, so gate it on isAvailable.
- Primary name now: `universal.reverse(wallet, 60n)` → primary string. Treat revert or `""` as none → show "none".

## User actions (verified in simulate: commit works)

### Start (one signature — commit)
Reads (all pure/eth_call, no tx):
1. `resolver = factory.predictProxyAddress(wallet, salt)` (checked: works).
2. `commitment = registrar.makeCommitment(label, wallet, secret, zeroAddr, resolver, duration, zeroHash)` (checked: returns bytes32).
Send:
3. `registrar.commit(commitment)` — simulated OK.
Store label, secret, salt, resolver, and the commit timestamp (Date.now() at landing) in localStorage.

Wait 60s (use MIN_COMMITMENT_AGE) from commit landing (+3s buffer). Progress bar during wait; "Finish" button disabled until elapsed.

### Finish (one signature — a batch of four calls, sent together via one Safe transaction)
1. `USDC.approve(registrar, price)` — exact price = base+premium (NOT unlimited). Needs the wallet to hold that much USDC.
2. `factory.deployProxy(RESOLVER_IMPL, salt, init)` where
   `init = encodeFunctionData({ abi: resolverAbi, functionName: "initialize", args: [[{ account: wallet, roleBitmap: ALL_ROLES }], [ encodeFunctionData({ abi: resolverAbi, functionName:"setAddress", args:[dnsName, 60n, wallet] }) ]] })`.
3. `registrar.register(label, wallet, secret, zeroAddr, resolver, duration, USDC, zeroHash)`.
4. `reverseRegistrar.setName("label.eth")` — sets primary name.

Note: `deployProxy` with nested init-bytes could not be hand-simulated here (the simulate tool can't encode the nested bytes object — it returned an RPC params error, not a contract error). The library documents this exact four-call batch as the working ENS v2 Finish flow; trust it. Build init in-app with viem `encodeFunctionData`/`encodeAbiParameters`, never paste hex.

After the batch lands, refresh isAvailable (now taken), primary name (now "label.eth"), and clear the pending state from localStorage. Show success in `result`.

## Traps
- Old ETHRegistrarController flow does NOT work — use ETHRegistrar.
- Price is USDC (6 decimals), not ETH.
- `getRegisterPrice` reverts on taken names — only read it when isAvailable is true.
- ALL_ROLES must be the literal `BigInt("0x"+"1".repeat(64))`; wrong bitmap → `EACInvalidRoleBitmap`.
- Finishing before 60s from commit → custom-error revert. Count from when commit LANDED + ~3s.
- Keep secret/salt/label/resolver across the two signatures (localStorage).
- Never let floats touch the on-chain amount; parse the price as integer USDC units (base+premium) and only divide by 1e6 for display.
```
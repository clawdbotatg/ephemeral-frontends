# ENS v2 (register a .eth name, primary name)
Also: ens, name, names, domain, eth, register, registrar, resolver, reverse, primary

Ethereum (1). This is ENS v2 (live since October 2026). The old ETHRegistrarController flow does not work.
Registration is paid in USDC, not ETH.

- ETHRegistrar: `0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81`
- VerifiableFactory (deploys the name's resolver): `0x77510ba162dfeA3d8989E3f0928a691B345730D2`
- PermissionedResolver implementation: `0x565b0F456a04Ac9b48758190e90030623Cff57C5`
- Reverse registrar: `0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb`
- Universal resolver: `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`
- USDC: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` (6 decimals)

```ts
const registrarAbi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)",
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)",
  "function MIN_COMMITMENT_AGE() view returns (uint64)",
]);
const factoryAbi = parseAbi([
  "function predictProxyAddress(address sender, uint256 salt) view returns (address)",
  "function deployProxy(address implementation, uint256 salt, bytes data) returns (address)",
]);
const resolverAbi = parseAbi([
  "struct Grant { address account; uint256 roleBitmap; }",
  "function initialize(Grant[] grants, bytes[] calls)",
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
]);
const reverseAbi = parseAbi(["function setName(string name) returns (bytes32)"]);
const universalAbi = parseAbi(["function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)"]);
```

`label` is the name without ".eth". `duration` = `365n * 24n * 60n * 60n`. Price = `base + premium`, in USDC.
Primary name now: `universal.reverse(wallet, 60n)` → `primary` (`""` when there is none; treat a revert the same).

`getRegisterPrice` reverts for a taken name: read it only after `isAvailable` is true. Say "available" or "taken",
never "not available". Names are 3 characters or more.

Start (one call):
1. Make a random 32-byte `secret` and a random `salt` (uint256). Keep both (and the label) until Finish.
2. `resolver = factory.predictProxyAddress(wallet, salt)`.
3. `commitment = registrar.makeCommitment(label, wallet, secret, zeroAddress, resolver, duration, zeroHash)`.
4. Send `registrar.commit(commitment)`.

Wait `MIN_COMMITMENT_AGE()` seconds (60) after that lands. Count from when the Start transaction landed, plus 3 s.
Finishing too early reverts with a custom error. Keep `label`, `secret`, `salt` and `resolver` in `localStorage`
between the two signatures. Show the wait with `<Progress startedAt ms exact label />`.

`const ALL_ROLES = BigInt("0x" + "1".repeat(64));` That is the hex digit 1 written 64 times
(0x1111…1111). Copy this line as it is. It is NOT `2n ** 64n - 1n` and NOT `2n ** 256n - 1n`: those revert with
`EACInvalidRoleBitmap`.

Finish (one batch of four calls):
1. `USDC.approve(registrar, price)`
2. `factory.deployProxy(RESOLVER_IMPL, salt, init)` where
   `init = encodeFunctionData({ abi: resolverAbi, functionName: "initialize", args: [[{ account: wallet, roleBitmap: ALL_ROLES }], [encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dnsName, 60n, wallet] })]] })`
   and `dnsName` is the DNS wire form of "label.eth": `concat([numberToHex(labelBytes.length, { size: 1 }), toHex(label), "0x03", toHex("eth"), "0x00"])`.
3. `registrar.register(label, wallet, secret, zeroAddress, resolver, duration, USDC, zeroHash)`
4. `reverseRegistrar.setName("label.eth")`

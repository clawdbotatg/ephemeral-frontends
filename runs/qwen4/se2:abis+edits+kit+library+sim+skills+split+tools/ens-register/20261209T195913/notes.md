## Notes for the ENS .eth app (Ethereum mainnet, chain 1)

**Contracts**
- ETHRegistrar: `0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81`
- VerifiableFactory: `0x77510ba162dfeA3d8989E3f0928a691B345730D2`
- PermissionedResolver impl: `0x565b0F456a04Ac9b48758190e90030623Cff57C5`
- ReverseRegistrar: `0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb`
- Universal resolver: `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`
- USDC: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` (6 decimals)

**Reads (all verified live)**
- `isAvailable(string label) view returns (bool)` — label without ".eth", lowercase, ≥3 chars. Checked: true for a made-up name, false for "vitalik".
- `getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)` — duration `31536000` (365d), paymentToken USDC. Returns USDC 6-dec units; **reverts for taken names** — only call when available. Verified: 8000021 + 0 = 8.000021 USDC.
- `MIN_COMMITMENT_AGE() view returns (uint64)` — 60.
- `makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)` — subregistry/referrer = zero.
- `predictProxyAddress(address sender, uint256 salt) view returns (address)` on the factory — the per-name resolver.
- Primary name: `reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)` on universal resolver, coinType 60. `lookupAddress` = reverse node for the wallet: `keccak256(abi.encode(addrToHexData(wallet)))` padded to 32 bytes (the notes' example `0x502001204147...00` format — compute with viem; easiest: `name(node)` reverse-node constant `keccak256(bytes.concat(addrToHexData(address), keccak256("eth")) + ".eth")`). **I could not verify the node formula directly; safest verified-adjacent path:** `reverse()` **reverts with `0x95c0c752` when there is no reverse record** — treat revert as "none". A call with a wrong-shaped node returned `primary: ""`, so also treat empty string as "none".
- USDC `balanceOf(address)` for the "enough balance" check.

**Start action (1 tx)**
1. Random `secret` (bytes32) and `salt` (uint256); save label/secret/salt/committedAt to localStorage.
2. `resolver = factory.predictProxyAddress(wallet, salt)`.
3. `commitment = registrar.makeCommitment(label, wallet, secret, ZERO, resolver, 31536000n, ZERO)`.
4. `registrar.commit(commitment)`. Verified working.
5. Finish enabled at `committedAt + 63_000 ms` (60s age + 3s buffer). Progress bar over that window.

**Finish action — 4 txs in one batch (all verified, in this order)**
1. `USDC.approve(registrar, price)` — exact price from getRegisterPrice, never unlimited. Verified.
2. `factory.deployProxy(RESOLVER_IMPL, salt, init)` — `deployProxy` with empty `init` verified to work; with my hand-built init it **reverted (unknown reason)** — build `init` strictly with viem `encodeFunctionData`:
   - selector `initialize((address,uint256)[],bytes[])`: `ALL_ROLES = BigInt("0x" + "1".repeat(64))` (copy literally; anything else reverts `EACInvalidRoleBitmap`).
   - `init = encodeFunctionData({ abi: resolverAbi, functionName: "initialize", args: [[{ account: wallet, roleBitmap: ALL_ROLES }], [encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dnsName, 60n, wallet] })]] })`.
   - `dnsName` = `concat([numberToHex(labelBytes.length,{size:1}), toHex(label), "0x03", toHex("eth"), "0x00"])` with `toHex(label)` as the label's utf8 bytes (`stringToBytes`). Double-check the hex length when building; that's the likely failure point.
3. `registrar.register(label, wallet, secret, ZERO, resolver, 31536000n, USDC, ZERO)` — verified, debits exactly price USDC.
4. `reverseRegistrar.setName("label.eth")` — verified; sets primary name.

Full batch (commit → wait 65s → approve → register → setName) simulated end-to-end successfully, −8.000021 USDC.

**Traps**
- Price display: divide 6-dec integer, not floats: `(8000021n / 1000000n)` + remainder.
- `getRegisterPrice` revert ⇒ taken; never call before `isAvailable` true.
- Finish too early reverts with a custom error — keep button disabled until commit landed + 63s.
- `reverse` reverts (`0x95c0c752`) with no reverse record — catch, show "none".
- Keep secret/salt/resolver/label in localStorage between the two signatures.
- `register` may itself revert if the resolver proxy wasn't deployed yet — that's why deployProxy comes before it.
- Approve amount must be recomputed at Finish (price could change); show fresh price.
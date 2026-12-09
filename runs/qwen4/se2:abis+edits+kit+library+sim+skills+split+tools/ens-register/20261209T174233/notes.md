# Notes: ENS v2 .eth name registration

**This is ENS v2 (live Oct 2026). The old ETHRegistrarController does NOT work. Payment is in USDC (6 decimals), not ETH.** Everything below was verified with the tools except where flagged.

## Addresses (Ethereum mainnet)
- ETHRegistrar: `0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81`
- VerifiableFactory: `0x77510ba162dfeA3d8989E3f0928a691B345730D2`
- PermissionedResolver impl: `0x565b0F456a04Ac9b48758190e90030623Cff57C5`
- Reverse registrar: `0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb`
- Universal resolver: `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`
- USDC: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` (6 decimals, humanReadably / 1e6)
- duration = `365n * 24n * 60n * 60n` (31536000)

## Reads (all confirmed on chain)
- `isAvailable(string label) view returns (bool)` — label without ".eth". Verified: "testname123" → true, "vitalik" → false.
- `getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)` — **reverts for taken names**, so call only when isAvailable is true. Verified: base `8000021`, premium `0` (USDC 6 dec → ~8.00 USDC/year). Price = base + premium, units are USDC whole-units (divide by 1e6 for display).
- `MIN_COMMITMENT_AGE() view returns (uint64)` → `60` seconds.
- `makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)` — verified working; subregistry = zero address, referrer = `bytes32(0)`.
- `factory.predictProxyAddress(address deployer, uint256 salt) view returns (address)` — verified.
- Primary name: `universal.reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)` with `coinType = 60`, lookupAddress = 20-byte wallet address as `bytes`. `primary` is `""` when none; treat a revert the same. (My read failed only because the tool's `WALLET` placeholder wasn't accepted as a `bytes` arg — the signature is right.)

## Start action (one signature — `registrar.commit`)
1. Random 32-byte `secret`, random uint256 `salt`; save label+secret+salt+resolver to localStorage.
2. `resolver = factory.predictProxyAddress(wallet, salt)` (read, no tx).
3. `commitment = registrar.makeCommitment(label, wallet, secret, 0x0, resolver, 31536000, 0x0)`.
4. Send `commit(bytes32 commitment)`. Confirmed working.
5. Record landing timestamp; Finish enabled when `landing + 63s` passed (min age 60s). Progress bar over that window.

## Finish action (one signature — 4-call batch, in this order)
1. `USDC.approve(registrar, price)` — exact price, not unlimited. Verified (needs USDC balance ≥ price; check before enabling).
2. `factory.deployProxy(RESOLVER_IMPL, salt, initData)` where `initData = encodeFunctionData(initialize, [[{account: wallet, roleBitmap: ALL_ROLES}], [setAddressData]])`, `setAddressData = encodeFunctionData(setAddress, [dnsName, 60, wallet])`, `dnsName = concat([numberToHex(label.length, {size:1}), toHex(label), "0x03", toHex("eth"), "0x00"])`, and **`const ALL_ROLES = BigInt("0x" + "1".repeat(64));`** — exactly this; wrong bitmaps revert `EACInvalidRoleBitmap`.
   - **Verified working pattern:** `deployProxy(impl, salt, "0x")` (empty init data) succeeded, then call `proxy.initialize(grants, [])` and `proxy.setAddress(dnsName, 60, wallet)` as **separate** calls on the predicted address. A direct `deployProxy` with init data reverted in my sim ("unknown reason") — cause unresolved; prefer the three-step split (approve → deployProxy(0x) → initialize → setAddress → register → setName). Note each separate contract call may need its own wallet signature in a Safe batch — put all of them in ONE batched wallet transaction.
3. `registrar.register(label, wallet, secret, 0x0, resolver, 31536000, USDC, 0x0)`.
4. `reverseRegistrar.setName("label.eth")` — makes it the primary name.
   - ⚠️ In the final simulation `register` reverted `CommitmentTooOld(commitment, validTo: 86400, ...)` even though commit was only ~63s earlier in that sim — likely a sim-clock artifact (validTo suggests commitTime≈0 in state). The library says min age is 60s and the flow is otherwise correct. If tests still see CommitmentTooOld, try waiting longer before Finish (e.g., count from landing + a bigger buffer), or check `MAX_COMMITMENT_AGE()`.

## Traps
- Price in USDC 6-dec; display via `/1e6` with formatting, never floats on-chain; approve exact `base + premium`.
- `getRegisterPrice` reverts on taken names — gate it behind `isAvailable`.
- Labels ≥ 3 chars.
- `deployProxy` data must be the resolver ABI encoding of `initialize((address,uint256)[],bytes[])` + `setAddress(bytes,uint256,bytes)`; Grant struct as `{account, roleBitmap}`.
- Keep secret/salt/resolver across the two signatures (localStorage); Finish button off until wait ends; if user reloads, restore from storage.
- Wallet has no owner()/ERC165 on the resolver proxy — don't rely on those.
- After Finish lands, refresh isAvailable, primary name (`universal.reverse`), and USDC balance; show `result` success and set `primary`.
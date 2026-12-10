Notes for the app author:

## Contracts (Ethereum, ENS v2 — the old ETHRegistrarController does not work; pay in USDC, not ETH)

- **ETHRegistrar**: `0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81`
- **VerifiableFactory** (deploys each name's resolver): `0x77510ba162dfeA3d8989E3f0928a691B345730D2`
- **UUPSProxyLogic** (what deployProxy delegatecalls into): `0x8E77da0dAb32EfCc1C75e0Bd0e17680EBe0b1414`
- **PermissionedResolver** implementation: `0x565b0F456a04Ac9b48758190e90030623Cff57C5`
- **ReverseRegistrar**: `0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb`
- **Universal resolver** (primary name read): `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`
- **USDC**: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` (6 decimals)

## Reads (checked live)

- `registrar.isAvailable(string label) view returns (bool)` — label without ".eth". `true` only when free. ("testname", "vitalik" → false; "walletappqz7x4m9" → true.)
- `registrar.getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)` — USDC 6-dec units; price = base + premium (example: 8000021 → 8.000021 USDC; premium was 0). **Reverts for taken names** — only read after `isAvailable` is true.
- `registrar.MIN_COMMITMENT_AGE() view returns (uint64)` → 60 (seconds).
- `factory.predictProxyAddress(address deployer, uint256 salt) view returns (address)` — resolver address for Finish.
- Primary name: `universal.reverse(WALLET, 60n) view returns (string primary, address resolver, address reverseResolver)`; `""` = none, revert = none. Show "none" when empty.
- Duration = `365n * 24n * 60n * 60n` = 31536000 (seconds, one year).

## Start (one signature)

1. Random 32-byte `secret`, random uint256 `salt`; keep both + label + resolver in localStorage.
2. `resolver = factory.predictProxyAddress(wallet, salt)`.
3. `commitment = registrar.makeCommitment(label, wallet, secret, zeroAddress, resolver, duration, zeroHash)` (view; checked working, returns e.g. `0x2179…`).
4. Send `registrar.commit(bytes32 commitment)` — verified works.
5. Enable Finish from commit-tx landed time + `MIN_COMMITMENT_AGE` + 3 s; progress bar during wait.

## Finish (one batch of 4 calls; verified approve works, price 8000021)

1. `USDC.approve(registrar, price)` — exact price, never unlimited.
2. `factory.deployProxy(PERMISSIONED_RESOLVER_IMPL, salt, data)` — **trap, key finding**: the factory's proxy uses UUPSProxyLogic whose init is `initialize(address implementation, bytes data)`. The `data` argument must be:
   ```
   encodeFunctionData({ abi: [function initialize(address,bytes)], functionName: "initialize",
     args: [RESOLVER_IMPL, resolverInit] })
   resolverInit = encodeFunctionData(PermissionedResolver, "initialize",
     [ [{account: wallet, roleBitmap: ALL_ROLES}],
       [encodeFunctionData("setAddress", [dnsName, 60n, wallet])] ])
   ```
   Passing PermissionedResolver's own init calldata (selector `f1122edf`) directly makes the batch revert (verified twice, with both role bitmaps). `deployProxy` with `0x` data succeeds, so the wrapper call itself is fine.
   - `ALL_ROLES = BigInt("0x" + "1".repeat(64))` — hex digit 1 ×64. NOT `2n**64n-1n` / `2n**256n-1n` (EACInvalidRoleBitmap). (Also tried `33…33`: also reverted.)
   - `dnsName` = DNS wire form of "label.eth": `concat([numberToHex(viem.bytesToHex(label).length... labelByteLen, {size:1}), toHex(label), "0x03", "0x657468", "0x00"])` (e.g. `0x0b77616c6c6574617070717a3778346d390365746800`).
3. `registrar.register(label, wallet, secret, zeroAddress, resolver, duration, USDC, zeroHash)` returns tokenId. (Unverified in simulate — got `CommitmentTooOld` because simulate couldn't wait past the age with the deploy failing in between; the library prescribes exactly this call. Commit verified; register itself only fails if Finish is too early.)
4. `reverseRegistrar.setName("label.eth")` — sets reverse record; primary name then reads via universal resolver.

## User actions

- **Type name**: read `isAvailable` (≥3 chars, lowercase). Show "available" or "taken" (never "not available"). Only fetch price when available.
- **Start**: pre-check available, USDC balance ≥ price (disable if short); commit tx.
- **Finish**: off until wait over; one batch as above; check USDC balance still ≥ price.
- On success: show `result`, clear localStorage pending, refetch everything.

## Traps

- Commit window: `MIN_COMMITMENT_AGE`=60 s, `MAX_COMMITMENT_AGE`=86400 s (from CommitmentTooOld error). Finishing before 60 s reverts.
- `getRegisterPrice` reverts on taken names — guard with `isAvailable`.
- USDC has 6 decimals; price display divide by 10⁶; never float amounts.
- Keep secret/salt/label/resolver across reloads (localStorage); Finish needs them.
- `reverse()` reverts for addresses with no name — treat as "none".
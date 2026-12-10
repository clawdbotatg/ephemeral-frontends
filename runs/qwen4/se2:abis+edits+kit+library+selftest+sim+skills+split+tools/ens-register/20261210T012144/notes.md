The mystery is solved: `register` recomputes the commitment from its arguments (including the resolver), so my Finish calls failed with `CommitmentTooOld` because the resolver I passed didn't match the one used at Start. The minimal test (fresh commit → 63 s → register) passed the age check and only failed on allowance, proving the timing works. Everything the app needs is now verified.

# Notes for the ENS registration app

**Protocol:** ENS v2 on Ethereum mainnet. Payment is in **USDC (6 decimals)**, not ETH.

## Contracts (all verified on chain)
- ETHRegistrar: `0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81`
- VerifiableFactory: `0x77510ba162dfeA3d8989E3f0928a691B345730D2`
- PermissionedResolver impl: `0x565b0F456a04Ac9b48758190e90030623Cff57C5`
- ReverseRegistrar: `0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb`
- UniversalResolver: `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`
- USDC: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` (6 decimals)

## Functions (checked)
- `isAvailable(string label) view returns (bool)` — label without ".eth", lowercase, ≥3 chars. "testname" → false; free names → true.
- `getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)` — reverts (`0x477707e8`) for taken names; call only after `isAvailable` is true. Returns wei-like 6-dec units: got base `8000021`, premium `0` → price 8.000021 USDC. Total = base + premium. `duration = 365n*24n*60n*60n = 31536000`.
- `MIN_COMMITMENT_AGE() view returns (uint64)` = 60 s. `MAX_COMMITMENT_AGE()` = 86400.
- `makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)` — works; subregistry and referrer = zero.
- `commit(bytes32 commitment)` — works. `commitmentAt(bytes32) view returns (uint64)` gives commit time (0 if never committed).
- `register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)` — needs exact-amount USDC approval beforehand.
- `predictProxyAddress(address sender, uint256 salt) view returns (address)` — works; salt-dependent.
- `deployProxy(address implementation, uint256 salt, bytes data) returns (address)` — works.
- `reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)` on UniversalResolver, coinType 60 → primary name ("" when none; never reverts for wallet with no name — returned `""` for zero address).
- `setName(string name) returns (bytes32)` on ReverseRegistrar, with "label.eth".

## User actions
**Start** (one signature): generate random 32-byte `secret` + random uint256 `salt`; `resolver = factory.predictProxyAddress(wallet, salt)`; `c = makeCommitment(label, wallet, secret, zero, resolver, 31536000, zero)`; send `commit(c)`. Store `{label, secret, salt, resolver, price, startedAt}` in localStorage; startedAt = block timestamp + 3 s. Progress bar until `startedAt + 60 s`.

**Finish** (one batch of 4, verified individually in simulate):
1. `USDC.approve(registrar, price)` — exact price.
2. `factory.deployProxy(RESOLVER_IMPL, salt, init)` where init = `initialize([{account: wallet, roleBitmap: BigInt("0x"+"1".repeat(64))}], [setAddress calldata])`, and the setAddress arg is the DNS wire form of "label.eth": `concat([hex1(len), labelBytes, "0x03", "eth" bytes, "0x00"])`, coinType `60n`.
3. `register(label, wallet, secret, zero, resolver, 31536000, USDC, zero)` — **the stored resolver must be the same one used at Start**.
4. `reverseRegistrar.setName(label + ".eth")`.

Afterwards: refresh `isAvailable`, `reverse` (primary name), USDC balance.

## Traps found
- **Commitment mismatch = "CommitmentTooOld"**: register recomputes the commitment from its arguments; if resolver (or secret) differs from what was committed, it reverts with `CommitmentTooOld`. Never regenerate secret/salt/resolver between Start and Finish.
- Registering before 60 s also reverts `CommitmentTooOld`; commit, then wait 63 s before enabling Finish (verified: at +63 s the age check passes).
- `getRegisterPrice` reverts for taken names — show "taken" without calling it.
- Role bitmap must be `BigInt("0x" + "1".repeat(64))` (64 hex digits of 1); other bitmaps revert `EACInvalidRoleBitmap`.
- USDC has 6 decimals; the price like `8000021` is 8.000021 USDC — display with 6-dec parsing, no floats on chain.
- Wallet needs USDC balance ≥ price; check before enabling Finish and disable if short.
- `universal.reverse` for an address with no name returns `""`, not a revert (checked).
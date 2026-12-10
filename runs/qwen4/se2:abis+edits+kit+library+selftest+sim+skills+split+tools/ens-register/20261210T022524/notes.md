# ENS v2 name registration — research notes (Ethereum mainnet)

This is **ENS v2**. The old `ETHRegistrarController` flow does not work. Registration is paid in **USDC** (6 decimals), not ETH. All addresses below were read from or simulate-verified on this chain.

## Contracts

| Contract | Address | Role |
|---|---|---|
| ETHRegistrar | `0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81` | availability, price, commit, register |
| VerifiableFactory | `0x77510ba162dfeA3d8989E3f0928a691B345730D2` | `predictProxyAddress`, `deployProxy` (name resolver) |
| PermissionedResolver impl | `0x565b0F456a04Ac9b48758190e90030623Cff57C5` | resolver implementation for `deployProxy` |
| ReverseRegistrar | `0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb` | `setName` → primary name |
| Universal resolver | `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` | read current primary name |
| USDC | `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` | payment token, 6 decimals |

## Reads (all confirmed)

- `isAvailable(string label) view returns (bool)` on registrar. `label` = name without ".eth", ≥3 chars.
- `getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)` — **USDC raw units (6 dp)**; price = `base + premium`. Verified: label `testwalletname`, duration `31536000` (=365 days), USDC → base 8000021 (8.000021 USDC), premium 0. **Reverts for a taken name** — only call after `isAvailable` is true.
- `MIN_COMMITMENT_AGE() view returns (uint64)` → **60** seconds.
- `predictProxyAddress(address sender, uint256 salt) view returns (address)` on factory — the resolver address for Finish. Verified.
- Primary name now: `universal.reverse(bytes(32-byte wallet), uint256 60)` → `(string primary, address resolver, address reverseResolver)`. Verified; returns `""` when the wallet has none (treat revert the same).
- `USDC.balanceOf(wallet)` for the pre-check against the price.

## User action 1 — "Start" (reserves, one signature)

1. Random 32-byte `secret` + random `salt` (uint256); keep both with `label` and `resolver` in `localStorage`.
2. `resolver = factory.predictProxyAddress(wallet, salt)`.
3. `commitment = registrar.makeCommitment(label, wallet, secret, zeroAddress, resolver, 31536000, zeroHash)` — pure; verified it returns a bytes32.
4. Send `commit(bytes32 commitment)`. **Verified in simulate.**
5. Count 60 s (from commit landing, +3 s) and show a progress bar. Errors: re-commit → `UnexpiredCommitmentExists`; registering before the age → `CommitmentTooOld` (also expires 24 h after commit).

## User action 2 — "Finish" (one batch, only enabled after the wait)

Library recipe: ① `USDC.approve(registrar, price)` ② `factory.deployProxy(RESOLVER_IMPL, salt, init)` ③ `registrar.register(...)` ④ `reverse.setName("label.eth")`.

- ① Verified (exact price, never unlimited).
- ② `deployProxy` works with empty data, but **my hand-built `initialize(Grant[] , bytes[])` calldata reverted ("unknown reason")**. If the writer includes it, build `init` carefully: grants `[{account: wallet, roleBitmap: BigInt("0x"+"1".repeat(64))}]` (hex digit 1 × 64 — not `2^64-1`, that reverts `EACInvalidRoleBitmap`), calls = `encodeFunctionData` of `setAddress(bytes name, uint256 60, bytes addressBytes)` with the DNS wire name `concat([numberToHex(labelBytes.length,{size:1}), toHex(label), "0x03", toHex("eth"), "0x00"])`. **A verified-working fallback: skip ②** — see below.
- ③+④ **Verified working as a batch without ②**: commit → wait 62 s → approve → `register(string label, address owner, bytes32 secret, address subregistry=zero, address resolver, uint64 duration=31536000, address USDC, bytes32 referrer=zero)` → `setName(string "label.eth")`. Wallet paid 8.000021 USDC, `isAvailable` flipped to false, all four calls succeeded. Recommend this 3-call batch (approve, register, setName), optionally with deployProxy in front if its calldata can be proven.

## Traps

- Price is in raw USDC units (6 dp); display `price/1e6`. Approve the exact price.
- `getRegisterPrice` reverts on taken names; check `isAvailable` first, message "available"/"taken".
- Keep secret/salt/label/resolver in `localStorage` between the two signatures.
- Finish too early → custom error revert; enable `finish` only after 63 s.
- Wallet has no USDC by default → pre-check `balanceOf` ≥ price and disable Finish with a short message.
- Names ≥ 3 chars only.
- After success, refresh availability, price and primary name.
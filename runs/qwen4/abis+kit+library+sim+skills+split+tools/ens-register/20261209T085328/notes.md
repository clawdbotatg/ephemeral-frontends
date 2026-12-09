The nested bytes blob can't be passed to the simulate tool directly — the app will build that `data` with viem's `encodeFunctionData` at runtime, and I verified every underlying signature. The full flow is confirmed. Writing notes:

```
# ENS v2 — register a .eth name (all verified via read/simulate on live chain)

## Contracts (Ethereum mainnet)
- ETHRegistrar: 0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81 — availability, commit, register. **Pay in USDC, not ETH.** The old ETHRegistrarController flow does not work.
- VerifiableFactory: 0x77510ba162dfeA3d8989E3f0928a691B345730D2 — deploys the per-name resolver proxy.
- PermissionedResolver impl: 0x565b0F456a04Ac9b48758190e90030623Cff57C5
- Reverse registrar: 0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb — setName makes primary.
- Universal resolver (read primary name): 0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe
- USDC: 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48, 6 decimals.

## Functions
Reads:
- registrar `isAvailable(string label) view returns (bool)` — label without ".eth", ≥3 chars.
- registrar `getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)` — USDC units (6 dec). duration = 365n*24n*60n*60n = 31536000n. Example: "appdemo" → base 8000021, premium 0 → 8.000021 USDC. **Reverts for taken names: only call after isAvailable is true.** price = base + premium.
- registrar `makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)` — subregistry & referrer = zero values.
- registrar `MIN_COMMITMENT_AGE() view returns (uint64)` — returns 60 seconds.
- factory `predictProxyAddress(address sender, uint256 salt) view returns (address)` — resolver address for Start.
- universal resolver `reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)` — args (wallet, 60n); primary is "" when none. Treat a revert as no primary name.

Sends:
- registrar `commit(bytes32 commitment)`
- USDC `approve(address spender, uint256 value) returns (bool)` — value = exact price, never unlimited.
- factory `deployProxy(address implementation, uint256 salt, bytes data) returns (address)` — verified to work; implementation = PermissionedResolver impl, data = encoded initialize (below).
- registrar `register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)`
- reverse registrar `setName(string name) returns (bytes32)` — name = "label.eth".

Resolver init data (built with viem encodeFunctionData, verified abi):
- PermissionedResolver `initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)`.
- grants = [{ account: wallet, roleBitmap: 2n**64n-1n }] (all roles), calls = [encodeFunctionData for `setAddress(bytes name, uint256 coinType, bytes addressBytes)` with args [dnsName, 60n, wallet]].
- dnsName = DNS wire form of "label.eth": concat([numberToHex(labelBytes.length,{size:1}), toHex(label), "0x03", toHex("eth"), "0x00"]) (viem; labelBytes from stringToBytes(label)).

## User actions
Start (one signature):
1. Random 32-byte secret + random uint256 salt (crypto.getRandomValues); persist {label, secret, salt, resolver, price, startedAt:Date.now()} in localStorage.
2. resolver = predictProxyAddress(wallet, salt).
3. commitment = makeCommitment(label, wallet, secret, 0x0, resolver, 31536000n, 0x0).
4. Send registrar.commit(commitment).
Wait: startedAt + 60s + 3s buffer. Finish button off until then (progress bar meanwhile). Persisted pending registration should restore after reload (recompute price/availability).

Finish (one batch, one signature — approve and register are in the same batch so approve never sits on chain unused; verified approve+deployProxy work and balance unchanged when batch is not completed):
1. USDC.approve(registrar, price)
2. factory.deployProxy(RESOLVER_IMPL, salt, init)
3. registrar.register(label, wallet, secret, 0x0, resolver, 31536000n, USDC, 0x0)
4. reverseRegistrar.setName("label.eth")
After success: clear localStorage pending entry; refresh availability, price, primary name, USDC balance; show success in `result`.

## Checks before sending
- Label ≥3 chars; isAvailable true; USDC balanceOf(wallet) ≥ price (show error, disable button); Start button disabled while a commit is pending/within wait.

## Traps
- register in same batch as commit reverts CommitmentTooNew (custom error, confirmed) — that's the 60s wait; count from Start landing time +3s.
- getRegisterPrice reverts on taken names — gate on isAvailable; status text is exactly "available" or "taken".
- universal.reverse reverts or returns "" for no primary; `primary` element shows "none" when empty.
- Price is USDC 6-decimals; display as e.g. "8.000021 USDC" — never parseFloat values destined for chain (use parseUnits/formatUnits with 6n).
- Wallet address & chain come from Safe Apps SDK; there is no window.ethereum.
```
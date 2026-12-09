Research is complete. Here are the notes.

```
# ENS v2 name registration on Ethereum mainnet (ENS v2, live Oct 2026 — old ETHRegistrarController does NOT work)

Payment is USDC (6 decimals), not ETH. Verified reads: MIN_COMMITMENT_AGE()=60, isAvailable("mytestname123")=true,
getRegisterPrice("mytestname123", 31536000, USDC) = [8000021, 0] (i.e. 8.000021 USDC; price = base + premium, 6 decimals).
Duration for one year: 365n*24n*60n*60n = 31536000n.

## Addresses (all Ethereum mainnet, 1)
- ETHRegistrar: 0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81
- VerifiableFactory (deploys resolver): 0x77510ba162dfeA3d8989E3f0928a691B345730D2
- PermissionedResolver impl: 0x565b0F456a04Ac9b48758190e90030623Cff57C5
- ReverseRegistrar: 0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb
- Universal resolver: 0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe
- USDC: 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 (6 decimals)

## Signatures
ETHRegistrar (all confirmed via abi tool):
- function isAvailable(string label) view returns (bool)   // label = name without ".eth"
- function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)  // USDC 6dp; REVERTS if name taken — only read after isAvailable true
- function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)
- function commit(bytes32 commitment)                      // nonpayable; simulated OK
- function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)
- function MIN_COMMITMENT_AGE() view returns (uint64)      // 60
VerifiableFactory:
- function predictProxyAddress(address deployer, uint256 salt) view returns (address proxy)
- function deployProxy(address implementation, uint256 salt, bytes data) returns (address proxy)
ReverseRegistrar: function setName(string name) returns (bytes32)   // name = "label.eth"
Universal resolver: function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)
  // primary name: reverse(wallet, 60n) -> primary ("" when none; treat a revert the same; verified: returns "" for a fresh address)
USDC: standard balanceOf / approve.

## User actions
Reads (always, via wallet RPC):
1. available = registrar.isAvailable(label)          // label length >= 3, lowercase check client-side
2. price = base + premium from getRegisterPrice(label, 31536000, USDC) — only if available
3. primary = universal.reverse(wallet, 60) -> primary string, or "none"
4. usdcBalance = USDC.balanceOf(wallet) — warn if < price

Start (1 tx, simulated commit works):
- Generate random bytes32 secret and random uint256 salt; store label, secret, salt in localStorage (Finish needs them, possibly after reload).
- resolver = factory.predictProxyAddress(wallet, salt)
- commitment = registrar.makeCommitment(label, wallet, secret, ZERO_ADDRESS, resolver, 31536000n, ZERO_HASH)
- send registrar.commit(commitment)
- On success record landed time; wait MIN_COMMITMENT_AGE (60 s) + 3 s margin; progress bar over that window.

Finish (enabled only when wait is over; ONE batch of 4 calls, signed once):
1. USDC.approve(registrar, price)        // exact price, never unlimited; simulated OK
2. factory.deployProxy(RESOLVER_IMPL, salt, init) where init = encodeFunctionData of PermissionedResolver.initialize(
     [ { account: wallet, roleBitmap: BigInt("0x"+"1".repeat(64)) } ],
     [ encodeFunctionData(setAddress, [dnsName, 60n, wallet]) ] )
   dnsName = DNS wire form of "label.eth": concat([numberToHex(labelBytes.length,{size:1}), toHex(label), "0x03", toHex("eth"), "0x00"])
   (PermissionedResolver ABI confirmed: initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls),
    setAddress(bytes name, uint256 coinType, bytes addressBytes))
3. registrar.register(label, wallet, secret, ZERO_ADDRESS, resolver, 31536000n, USDC, ZERO_HASH)
   (simulated register with a bogus commitment reverted with the commitment-mismatch custom error, as expected —
    it works only after a real commit landed; trust this flow)
4. reverseRegistrar.setName("label.eth")

After Finish lands: clear localStorage reservation, invalidate queries (availability, price, primary name, USDC balance),
show success in data-test="result".

## Traps
- Price in USDC 6 decimals; display as e.g. "8.00 USDC" — convert with BigInt, never floats.
- getRegisterPrice reverts on a taken name: never call it when isAvailable is false; status text must say "taken".
- Finish before MIN_COMMITMENT_AGE reverts with a custom error; keep the button off and show progress.
- label must be ≥ 3 chars; strip a user-typed ".eth" suffix; treat input case-insensitively (lowercase it).
- universal.reverse can revert for some addresses — catch and show "none".
- Keep secret/salt/resolver/label in localStorage between the two signatures; validate them on load.
```
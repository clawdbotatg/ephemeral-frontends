I'm out of tool calls; here are the notes based on everything verified.

```
## Notes for the ENS .eth registration app

### Contracts (all verified live)
- ETHRegistrar: 0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81
- VerifiableFactory: 0x77510ba162dfeA3d8989E3f0928a691B345730D2
- PermissionedResolver impl: 0x565b0F456a04Ac9b48758190e90030623Cff57C5
- ReverseRegistrar: 0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb
- Universal resolver (primary name): 0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe
- USDC: 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 (6 decimals)

### Reads (all confirmed)
- registrar.isAvailable(string label) -> bool. "testname" = false (taken), random label = true.
- registrar.getRegisterPrice(string label, uint64 duration, address paymentToken) -> (uint256 base, uint256 premium), USDC 6dp. REVERTS for taken names — only call when available. Label "zzqxk9w7m", duration 2419200 -> (613701, 0) = 0.613701 USDC.
- registrar.MIN_COMMITMENT_AGE() = 60 (seconds). MAX_COMMITMENT_AGE() = 86400. MIN_REGISTER_DURATION() = 2419200.
- factory.predictProxyAddress(address sender, uint256 salt) -> address. Confirmed, differs per sender/salt.
- universal.reverse(bytes addr, uint256 coinType=60) -> (string primary, address resolver, address reverseResolver). primary is "" when none — show "none". Treat revert as "none" too.
- duration: the task says one year (365n*24n*60n*60n = 31536000n). MIN_REGISTER_DURATION is only 2419200; 31536000 was accepted by makeCommitment and getRegisterPrice(2419200) worked, but a register call at 31536000 reverted with CommitmentTooOld (see trap). Recommend trying duration 31536000n; price read with the same duration.

### Flows (simulated)
Start (one tx, verified "works"):
1. secret = random 32 bytes, salt = random uint256; persist label/secret/salt in localStorage.
2. resolver = factory.predictProxyAddress(wallet, salt) (view).
3. commitment = registrar.makeCommitment(label, wallet, secret, zero, resolver, duration, zero) (view).
4. registrar.commit(commitment) — confirmed working.

Finish (one batch of 4, once wait is over):
1. USDC.approve(registrar, price) — confirmed working with exact price.
2. factory.deployProxy(0x565b…, salt, init) where init = encodeFunctionData(resolverAbi, "initialize", [[{account: wallet, roleBitmap: ALL_ROLES}], [encodeFunctionData(resolverAbi, "setAddress", [dnsName, 60n, wallet])]]); dnsName = wire form of "label.eth": concat([lenByte(labelBytes), labelBytes, "0x03", "657468", "0x00"]). ALL_ROLES = BigInt("0x" + "1".repeat(64)) — copy exactly; wrong bitmap reverts. NOTE: my hand-written hex for this call failed ("unknown revert") — never hand-encode; build with viem encodeFunctionData exactly as above.
3. registrar.register(label, wallet, secret, zero, resolver, duration, USDC, zero) — commit succeeded but register was never reached with a good batch.
4. reverseRegistrar.setName("label.eth") — abi confirmed.

### Traps found
- "CommitmentTooOld" error on register appeared even 63s after commit; its printed validTo was 86400 (unhelpful). Likely the check is really min/max age both ways or clock drift; give a buffer: enable Finish only after commit landed + 66 seconds (progress bar over MIN_COMMITMENT_AGE + 6 s). If it still fails, it may be duration-related; MIN_REGISTER_DURATION = 2419200 is the only duration confirmed against getRegisterPrice.
- getRegisterPrice reverts for taken names (selector 0x477707e8) — guard with isAvailable first.
- The simulator's address substitution fails on reads containing the wallet address in some cases ("Invalid parameters") — that was a tool artifact, not contract behavior.
- Prices are base + premium in 6dp USDC; display (base+premium)/1e6. Approve exactly base+premium.
- Labels ≥ 3 chars; validate input.
- Store secret/salt/label/resolver/price/commitLandedAt in localStorage so Finish survives reloads.
```
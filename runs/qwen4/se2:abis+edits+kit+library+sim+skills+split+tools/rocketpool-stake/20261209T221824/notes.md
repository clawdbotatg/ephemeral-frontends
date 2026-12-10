## Notes for the app writer

### Verified on chain (Ethereum, via `read`/`abi`/`find`)

**Beacon deposit contract (the real one):**
`0x00000000219ab540356cBB839Cbe05303d7705Fa`
Read from `DepositSecurityModule.DEPOSIT_CONTRACT()`. This is the canonical value, not from memory.

**DepositSecurityModule (IN USE, 5 events/day):** `0x39bb5d491e98a44d1bfe8047a737a81e296a63e0`
ABI includes: `DEPOSIT_CONTRACT() view returns (address)`, `STAKING_ROUTER() view returns (address)`, `isDepositsPaused() view returns (bool)`, `getGuardians() view returns (address[])`.
I did **not** call `STAKING_ROUTER()` or `isDepositsPaused()` — call counts ran out. They are cheap, safe reads and give the app a real "deposits paused / not paused" check.

**RocketDepositPool (IN USE, 4 events/day):** `0xce15294273cfb9d9b628f4d61636623decdf4fdc`
Real functions (from `abi`): `deposit() payable`, `getMinimumBondSize` is **absent**; present are `getBalance()`, `getExcessBalance()`, `getMaximumDepositAmount()`, `getTotalQueueLength()`, `getStandardQueueLength()`, `assignDeposits(uint256)`, `maybeAssignDeposits(uint256)`, `version() view returns (uint8)`.
This is the **node operator** pool: `deposit()` is `payable` and mints nothing to the caller — it is not a "send ETH, get rETH" function. `getDepositContract()` **does not exist** here (it reverted). Do not build the user stake on this contract.

### NOT verified — do not hard-code these

1. **rETH token address.** I never got a confirmed one. `find "RethToken"` returned only quiet lookalikes (`0x993551184c994737dada24d6a0c6b54ee0196971`, `0x73d46e164437e0268a7addefcad825ab84f599dd`, `0x9559aaa82d9649c7a7b220e7c461d2e74c9a3593`, `0xd1ec19a773de54897487dd4007f8cca5e220633b`, `0x4c15604b63234afee924e93344f62cc434f37905`, `0x4f54c5bcbf531ca80c01f10ebf9043e99ec6e252`, `0x8ddd6dde475c6a0df1fdba30ea47269585e29512`, …) and none were checked for code, `getExchangeRate`, `getEthValue`, or `balanceOf`. `find "RETH"`/`"reth"` returned ~40 more, all quiet.
2. **`getExchangeRate()` / `getEthValue(uint256)`** — never read, so the `rate` number has no verified source or decimal scale.
3. **RocketStorage** — two instances exist, `0x1d8f8f00cfa6758d7be78336684788fb0ee0fa46` (older shape: `getAddress(bytes32)`, `getBool(bytes32)`, `kcck256str` absent) and `0x6816184f231aa6af7f959d99ec0ace5731ab33f0` (has `kcck256str(string) pure returns (bytes32)`). Both return **zero / false** for `deposit_contract.address` and `rethtoken.address`, so they are stale/unrelated. Keys I computed and tried: `kcck256str("deposit_contract.address") = 0x44e91feac7aedfeef5095e049a8484c8fae292c52a7b695cf1145327143b3240`, `kcck256str("rethtoken.address") = 0xa05e72efee679dd3735257419c8e2c801f2a80672311da2819363b1e3fd8f87f`. Both map to `0x0`. Dead end.
4. No `IDeposits` contract exists on this chain; `find "staking router"` gave only quiet lookalikes, unchecked.

### Consequence

I could not simulate any transaction, so **no write call is verified** and none should be written. `approve` on rETH is also impossible (rETH is minted for `msg.value`, it is not an ERC-20 you transfer in) — but that conclusion depends on the unverified token address.

### If someone gets a few more tool calls

Read, in this order, from the wallet's `useAccount().address`:
1. `DepositSecurityModule(0x39bb…63e0).STAKING_ROUTER()` → likely the user-facing entry point; `abi` it and simulate a small value-bearing deposit with a `reads` of `balanceOf(WALLET)` on whatever token it returns.
2. `DepositSecurityModule(0x39bb…63e0).isDepositsPaused()` — read it, and if true disable the `stake` button with a short message rather than sending.
3. From the router/token found in step 1, read `getExchangeRate()` and `getEthValue(1 ether)` before showing `rate` or `receive`. Keep the maths in `bigint` (both are 18-decimal wei-per-rETH ratios); never convert through `Number`.

Until 1–3 return real values, the honest app shows `eth-balance` from `useAccount()` + a balance read, and reports that the rETH flow is unavailable instead of sending ETH to an unverified address.
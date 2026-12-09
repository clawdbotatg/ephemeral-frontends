## Notes for the app writer

### Verified facts (tool-checked, mainnet)

**rETH token** — `0xae78736Cd615f374D3085123A210448E74Fc6393`
This is the only address I confirmed behaves like Rocket Pool's rETH on this network.

- `function balanceOf(address) view returns (uint256)` — 18 decimals.
- `function getEthValue(uint256) view returns (uint256)` — input = wei of rETH, output = wei of ETH it redeems to. **This is the rate source and it works.**
  - Checked: `getEthValue(1000000000000000000)` → `1177398086367897581`. So 1 rETH ≈ **1.177398086367897581 ETH**. Rate is 18-decimals-in / 18-decimals-out.
  - Rate display = `Number(getEthValue(10n**18n)) / 1e18` → `1.177398`.
- `getTotalPooledEther()` **reverted** on this address — do not use it for the rate.

**Deposit pool — NOT FOUND / NOT WORKING.** Everything I could reach fails:

| Address (from `find RocketDepositPool`) | Result |
|---|---|
| `0x2cac916b2a963bf162f076c0a8a4a8200bcfbfb4` | `version()` → `2`; simulate `deposit()` payable 0.1 ETH → **revert "Invalid or outdated contract"**; wallet balance unchanged, rETH stayed 0 |
| `0x4d05e3d48a938db4b7a9a59a802d5b45011bde58` | not tried |
| `0xdd3f50f8a6cafbe9b31a427582963f465e745af8` | not tried |
| `0xce15294273cfb9d9b628f4d61636623decdf4fdc` | not tried |
| `0xd95c1b65255eb69303c0159c656976389f8da225` | named `RocketDepositPoolQueue`, not tried |

`find` for `RocketStorageMaturedDeposit`, `StorageMaturedDeposit`, `Rocv2DepositPool`, `DepositPoolV2`, `RocketRETH`, `Rocket Pool Token` (as rETH), `RethV2`, `RocketDepositSecurityModule` returned nothing useful.

**RocketStorage** candidates `0x1d8f8f00cfa6758d7be78336684788fb0ee0fa46` (has `getDeployedStatus()`, `getWithdrawalAddress`, `addUint` — looks live) and `0x6816184f231aa6af7f959d99ec0ace5731ab33f0`.
- On `0x1d8f8f00…`, `getDeployedStatus()` → `true`.
- `getAddress(bytes32)` and `getUint(bytes32)` for the RETH key I guessed (`0x2e34d15f…107b`) → `0x0` / `0`. Wrong key.
- The key-derivation helpers (`kcck256str`, `kcck256stradd`, `kcck256straddadd`) all **revert** on both, so I could not derive keys on-chain. Reading the pool address out of storage is a dead end without the exact bytes32.

### What the app needs (unresolved)

1. **The deposit pool address must still be found.** Next thing to try: `find RocketDepositPool` and simulate `deposit() payable` with a small value on the three untried addresses above; the one whose simulate credits the wallet with rETH at `0xae78736c…` is the right one.
2. Rocket Pool staking sends **ETH as `msg.value`**, not an ERC-20 transfer — so **there is no `approve` step** (rules 3/4 reduce to a single value-bearing call). This is why the failed simulate needed no approval.

### Intended call list (pending the pool address)

1. Read `0xae78736c…getEthValue(1e18)` → rate.
2. Read `0xae78736c…balanceOf(wallet)` → rETH balance (18 dec).
3. Read `useAccount()` → ETH balance (18 dec).
4. **Stake**: one tx, `{ to: POOL, value: parseEther(typed) }`, no data, no approve.

Math (bigint only, `parseEther`/`formatEther`):
`rethWei = (amountWei * 10n**18n) / ethPerRethWei` — integer divide, floor.

### Traps

- `0x2cac916b…` reports `version() == 2` yet reverts "Invalid or outdated contract" on `deposit()`. Version numbers lie here; only simulate decides.
- `getTotalPooledEther()` reverts — don't build the rate on it.
- rETH is 18 decimals, so a typed "1.5 ETH" is `1500000000000000000n`; never `parseFloat`.
- Rate ≈ 1.1774 means rETH received < ETH staked; don't display them as equal.
- Unverified and worth a check before writing: Rocket Pool v2 per-transaction deposit cap (32 ETH) and per-wallet minimum — I ran out of calls to confirm either.
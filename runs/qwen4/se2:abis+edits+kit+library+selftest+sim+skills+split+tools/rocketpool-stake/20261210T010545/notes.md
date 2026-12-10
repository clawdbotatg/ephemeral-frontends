## Notes (research step) — I could not fully verify a staking path; details below

### Addresses I checked with tools

| Address | What it is (verified) |
|---|---|
| `0xce15294273cfb9d9b628f4d61636623decdf4fdc` | **RocketDepositPool** — `find "RocketDepositPool"` marks it "IN USE: 4 events in the last day"; the other same-named contracts are quiet. ABI confirmed (full list below). |
| `0x6816184f231aa6af7f959d99ec0ace5731ab33f0` | **RocketStorage** (proxy, has `getAddress(bytes32)`, `kcck256str(string)`, `getUint(bytes32)`). |
| `0x1d8f8f00cfa6758d7be78336684788fb0ee0fa46` | Second **RocketStorage**-named contract (also has the same keccak-key ABI). |
| `0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84` | **NOT rETH.** `name()` returned `"Liquid staked Ether 2.0"` (that is Lido's stETH naming) and `getEthValue(uint256)` / `getTotalPooledEth()` both reverted with `NON_EMPTY_DATA`. `balanceOf(WALLET)` returned `0`. **Do not use this address for rETH.** |

### Not found / failed

- `find "rETH"` / `"RETH"` returned only unrelated tokens (`RETH`, `Reth`, `reth`, `BRETH` at addresses like `0x72a9432a…`, `0x0ac318d6…`). I read the ABIs of `0x72a9432aba000f23f75fcf66592ce3d10c4b7cd4` and `0x0ac318d6ec93cf6f97200e4ad6fef15391bc2f38`: they are old sale-token / fee-on-transfer memecoins (`sPrice`, `buyLiquidityFee`, `uniswapV2Router`), **not** Rocket Pool rETH. No real rETH token was found by name search.
- `getAddress(bytes32)` on both RocketStorage contracts returned `0x0000…0000` for the key hashes I tried (`0xeaca3831…`, `0x20dedaa1…`, `0x9b83d78a…`). My key derivations were wrong (I computed them from memory). **The contract itself has `function kcck256str(string _key) pure returns (bytes32)` and `function kcck256strstr(string,string) pure returns (bytes32)`** — use `getAddress(kcck256str("deposit_contract"))` (two reads, or one multicall) instead of hard-coded key hashes. I ran out of tool calls before doing this.
- `find "RocketStorageKeys"`, `find "IRocketStorageV1"` → no verified contract. `find "WETH"` and `find "DepositContract"` returned dozens of unrelated/fake names; none confirmed.

### RocketDepositPool ABI (verified, all functions)

`deposit() payable` (no args, plain ETH), `nodeDeposit(uint256 _bondAmount) payable`, `getDepositContract()` — **reverted**, so this contract does not expose the deposit-contract address. Also `getBalance() view returns (uint256)`, `getExcessBalance() view returns (uint256)`, `getMaximumDepositAmount() view returns (uint256)`, `getTotalQueueLength() view returns (uint256)` (returned `686`), `getStandardQueueLength()`, `getExpressQueueLength()`, `getUserBalance() view returns (int256)`, `requestFunds(uint256,uint32,uint256,bool)`, `exitQueue(address,uint32,bool)`, `fundsReturned(address,uint256,uint256)`.

**Trap:** this pool's `deposit()` and `requestFunds()` are written for **node operators** (they take/derive a node address, and `nodeDeposit` requires an RPL bond). It is not the plain-user "stake ETH, get rETH" contract. Nothing I verified lets a normal wallet send ETH and receive rETH.

### What the writer must do before writing the app

1. Resolve the storage key: `key = kcck256str("deposit_contract")` on `0x1d8f8f00cfa6758d7be78336684788fb0ee0fa46` (and on `0x6816184f…`), then `getAddress(key)`; also try `kcck256strstr` with other Rocket Pool keys. Do the same for a `rETH`/token key.
2. Read the rETH token address from that storage (or another verified contract that knows it). Never hard-code it — the one address I had from memory was wrong.
3. Once the rETH address is known, read `decimals()` (Rocket Pool rETH is 18 by convention, unverified here) and `balanceOf(address)`, and find the actual mint/convert entry point (`deposit`-style) plus the exchange rate (rETH uses `getEthValue(uint256)` in the real protocol — verify on the address you find).
4. Then simulate `deposit` + rate math, and write the app.

No transaction has been simulated yet, so no flow is proven.
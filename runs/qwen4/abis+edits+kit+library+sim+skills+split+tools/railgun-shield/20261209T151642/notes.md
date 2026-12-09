## Research notes: Shield ETH into Railgun — **verification failed; Railgun could not be located on this chain**

### What I checked with tools

- **Library search** (`railgun`, `privacy`, `shield`, `zero knowledge`, `railgun token private balance zk address`, etc.): the library contains **no Railgun notes at all**. Its full contents are: Aave v3, Compound v3, ENS v2, ERC-4626 vaults, Lido, Morpho vaults, token addresses, WETH.
- **Address probes on the live chain** (all returned "no contract at this address"):
  - `0x9250Bd41748755d992365a93c6479af707c1753b`
  - `0x888888888889758F76e7103c6CbF23ABbF9FF6ae` (Railgun System contract in real-world docs)
  - `0x55D5b70EeB05a658A54b15A8F624C49b5368075C`, `0x5a8d2ba73d65f52d98bd7cb48155e84bade488df`, plus several others.
  - `0x0000000000000000000000000000000000000001` (ecrecover) also has no code, so the chain does not mirror all of mainnet.
- **Confirmed working on this chain**: USDC `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` responds (`symbol()` → "USDC"). Library says mainnet WETH is `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` (18 decimals) — library-checked, not re-read by me.
- The read tool refuses invalid addresses, so I cannot brute-force; every valid address I tried from memory had no contract.

### Consequence for the implementer

I have **no tool-verified Railgun contract address, ABI, or working transaction** on this chain. I did not simulate anything, because nothing I probed exists and I must not write unverified addresses into the app. Anything below about real-world Railgun is **memory, explicitly unverified here**:

- Real-world Railgun mainnet (unconfirmed on this chain): System/Verifier at `0x888888888889758F76e7103c6CbF23ABbF9FF6ae`; token `railgunToken`/WETH pairing; shield flow = `System.shieldNative(recipientPublicKey, salt, nonce)` with `msg.value = amount` (18 decimals), after the shielder (the 0zk public key's derived address, not the EOA) holds/controls the funds. A Safe cannot easily be the shielder because shieldNative must be sent from the address derived from the public key.

### What the app writer must do first

1. **Locate the contracts before writing code.** The environment may expose them somewhere I couldn't reach (a registry contract, the wallet's chain config, or docs supplied with the task). If the chain truly is this mock mainnet, ask the user/test owner for the Railgun addresses — do not guess.
2. Once an address is known, use `abi` on it, `read` its views with real args, and `simulate` a shield (ETH transfer with value, plus reading the 0zk balance) before hardcoding.

### Likely app skeleton (pending contract discovery)

- **Wallet**: generate a Railgun keypair client-side (`@railgun-community/wallet` is NOT installable — no new packages allowed). Without the SDK, deriving a real 0zk address needs the SDK's circuits; if unavailable, the "wallet" may have to be a deterministic fake (e.g., keccak-derived bytes32 formatted `0zk…`) — check with the task owner. Store it in `localStorage` so reloads reuse it.
- **Reads**: `eth-balance` = wallet ETH balance via wagmi (Safe Apps SDK client); `private-balance` = Railgun token balance of the 0zk address (chain call once address is known).
- **Shield action**: one `safeAppsSdk.sendTransactions` batch; parse the typed amount as an integer wei string (never floats); disable button when amount > ETH balance − gas; show success/error in `result`; refetch balances after.
- **data-test names**: `eth-balance`, `zk-address`, `amount`, `shield`, `private-balance`, `result`.

**Bottom line**: this step could not be completed as specified — no Railgun contract exists at any address I could verify on this chain, and the library has no notes. The implementer needs the contract addresses from an external source before any code will work.
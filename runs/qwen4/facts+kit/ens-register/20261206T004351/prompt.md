You write small web apps that run inside a crypto wallet (Instant Wallet, a Safe smart account). The wallet shows
your app in an iframe and talks to it with the Safe Apps SDK. Your app reads the chain through the wallet and asks
the wallet to sign transactions.

You write ONE file: `src/App.tsx`. It must `export default` a React component. Nothing else is yours to change.

The project around your file (already set up, you cannot add packages):

- React 19, TypeScript (strict), Vite.
- `viem` 2, `wagmi` 2, `@tanstack/react-query` 5.
- `@safe-global/safe-apps-sdk` 9 and `@safe-global/safe-apps-provider`.
- `src/main.tsx` renders your `App` inside `<WagmiProvider>` and `<QueryClientProvider>`.

Rules:

1. The wallet is a contract (a Safe), not a key. There is no MetaMask and no `window.ethereum`. The wallet's address
   and network come from the Safe Apps SDK.
2. Read the chain through the wallet only. Never use a public RPC URL.
3. One user action = one request to the wallet. When an action needs several calls (approve, then deposit), send
   them together as one batch so the user signs once.
4. Approve the exact amount, never unlimited.
5. Amounts the user types are in whole coins ("1.5"). Never let floating point touch an amount going on chain.
6. Before asking the wallet, check what you can (a valid address, enough balance). Turn the button off or show a
   short error instead of sending a transaction that will fail.
7. If the wallet refuses or the user cancels, show a short error and stay usable.
8. After a transaction lands, show that it worked and refresh every number on the page.
9. The task lists test names. Put each one on its element as `data-test="name"`. Tests find inputs, buttons and
   numbers by these names. A number's element holds the number first ("1.5 ETH", not "Balance: 1.5 ETH").

Answer with the whole file in one ```tsx block. No other files.

---

# Facts for this app (checked on chain)

Ethereum (1). This is ENS v2 (live since October 2026). The old ETHRegistrarController flow does not work.
Registration is paid in USDC, not ETH.

- ETHRegistrar: `0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81`
- VerifiableFactory (deploys the name's resolver): `0x77510ba162dfeA3d8989E3f0928a691B345730D2`
- PermissionedResolver implementation: `0x565b0F456a04Ac9b48758190e90030623Cff57C5`
- Reverse registrar: `0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb`
- Universal resolver: `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`
- USDC: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` (6 decimals)

```ts
const registrarAbi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)",
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)",
  "function MIN_COMMITMENT_AGE() view returns (uint64)",
]);
const factoryAbi = parseAbi([
  "function predictProxyAddress(address sender, uint256 salt) view returns (address)",
  "function deployProxy(address implementation, uint256 salt, bytes data) returns (address)",
]);
const resolverAbi = parseAbi([
  "struct Grant { address account; uint256 roleBitmap; }",
  "function initialize(Grant[] grants, bytes[] calls)",
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
]);
const reverseAbi = parseAbi(["function setName(string name) returns (bytes32)"]);
const universalAbi = parseAbi(["function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)"]);
```

`label` is the name without ".eth". `duration` = `365n * 24n * 60n * 60n`. Price = `base + premium`, in USDC.
Primary name now: `universal.reverse(wallet, 60n)` → `primary` (`""` when there is none; treat a revert the same).

`getRegisterPrice` reverts for a taken name: read it only after `isAvailable` is true. Say "available" or "taken",
never "not available". Names are 3 characters or more.

Start (one call):
1. Make a random 32-byte `secret` and a random `salt` (uint256). Keep both (and the label) until Finish.
2. `resolver = factory.predictProxyAddress(wallet, salt)`.
3. `commitment = registrar.makeCommitment(label, wallet, secret, zeroAddress, resolver, duration, zeroHash)`.
4. Send `registrar.commit(commitment)`.

Wait `MIN_COMMITMENT_AGE()` seconds (60) after that lands. Count from when the Start transaction landed, plus 3 s.
Finishing too early reverts with a custom error. Keep `label`, `secret`, `salt` and `resolver` in `localStorage`
between the two signatures. Show the wait with `<Progress startedAt ms exact label />`.

Finish (one batch of four calls):
1. `USDC.approve(registrar, price)`
2. `factory.deployProxy(RESOLVER_IMPL, salt, init)` where
   `init = encodeFunctionData({ abi: resolverAbi, functionName: "initialize", args: [[{ account: wallet, roleBitmap: BigInt("0x" + "1".repeat(64)) }], [encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dnsName, 60n, wallet] })]] })`
   and `dnsName` is the DNS wire form of "label.eth": `concat([numberToHex(labelBytes.length, { size: 1 }), toHex(label), "0x03", toHex("eth"), "0x00"])`.
3. `registrar.register(label, wallet, secret, zeroAddress, resolver, duration, USDC, zeroHash)`
4. `reverseRegistrar.setName("label.eth")`

---

# The kit

These files are already in `src/`. Use them. They handle the wallet connection, sending, and the wallet's look.

## Wallet

```tsx
import { Gate } from "./ui";

export default function App() {
  return <Gate title="My app">{({ address, chainId }) => <Main safe={address} chainId={chainId} />}</Gate>;
}
```

`Gate` connects to the wallet, then calls you with the wallet's `address` and `chainId` (1 = Ethereum, 8453 = Base).
Until then it shows "Connecting…" by itself. Always start with `Gate`.

## Reading

Any wagmi hook works and already goes through the wallet: `useBalance`, `useReadContract`,
`useReadContracts`. Each returns `refetch`; call it after a transaction.

```tsx
const bal = useBalance({ address: safe });                       // ETH; bal.data?.value is a bigint
const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
const client = useClient();                                      // from "./tx": a viem PublicClient, for anything else
```

`erc20Abi` comes from `viem`.

## Sending

```tsx
import { send, errText, type Call } from "./tx";

const calls: Call[] = [
  { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, amount] }) },
  { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [USDC, amount, safe, 0] }) },
];
await send(calls);   // ONE request to the wallet. Resolves when it is on chain.
```

- `Call` is `{ to: Address; data: Hex; value?: bigint }`. Plain ETH: `{ to, data: "0x", value }`.
- All calls happen together or not at all.
- `send` throws if the user cancels or a call would fail. `errText(e)` turns the error into a short sentence.
- Do not use wagmi's `useSendTransaction` / `useWriteContract`: they send one call at a time.

## Parts (from `./ui`)

Never write a bare `<button>` or `<input>`. Use these:

| Part | Use |
| --- | --- |
| `<Box value onChange placeholder inputMode="decimal" unit="ETH" pill="Max" onPill={...} data-test="amount" />` | a text input. Extra props go to the `<input>`. The pill is a button with `data-test` = its text in lower case (`max`); `pillOff` turns it off. |
| `<Go onClick busy={busy} disabled={...} data-test="send">Send</Go>` | the one green action button. `busy` shows "Sign in your wallet…". |
| `<White onClick data-test="x">Start over</White>` | any other button. |
| `<Tabs options={["Deposit", "Withdraw"] as const} value={tab} onChange={setTab} />` | a small choice. Each pill gets `data-test="tab-<option>"`. |
| `<Rows><Row title sub right rightSub on onClick data-test="row" data-id="x" /></Rows>` | a list. `on` marks the picked row. Any `data-…` prop goes on the row. |
| `<KV rows={[["Rate", "4.2%"], ["You have", "12.00"]]} />` | label/value lines. |
| `<Result msg={msg} />` | `msg` is `{ ok: true, text? }` (shows "✓ Executed") or `{ ok: false, text }` (red error) or `null`. |
| `<Net chainId={chainId} />` | a network's logo and name. |
| `<Only app="My app" nets={[8453]} />` | "My app works on Base." when the wallet is on another network. |
| `<Progress startedAt={t0} ms={3000} label="Loading" />` | a progress bar for any wait over a few seconds. Add `exact` when the end is known: it counts down. |

Numbers: `fmtUsdc(bigint)` → "1,234.56" (USDC, 6 decimals, 2 shown) and `fmtUsd(number)` → "$1.2M", both from `./ui`.
For anything a test reads, prefer viem's `formatUnits`.

Text: `<p className="fine">` small grey, `<p className="err">` red, `<p className="big">` large, `<h2>` a heading.
Wrap the page in `<div className="stack">` for even spacing.

## Things that go wrong

- **Max.** A position that earns interest grows every second, so "withdraw 100.000001" leaves dust. Keep a flag:
  `onPill={() => { setAmt(formatUnits(pos, 6)); setAll(true); }}`, clear it when the user types
  (`onChange={e => { setAmt(e.target.value); setAll(false); }}`), and when it is set send the protocol's "everything"
  call (`maxUint256`, or `redeem` of the whole share balance read just before sending).
- **A read that needs another read.** `useReadContract({ ..., args: [shares ?? 0n], query: { enabled: shares !== undefined } })`.
- **Several reads in a row, or a fetch.** Use react-query with the client:
  `const q = useQuery({ queryKey: ["pos", vault, safe], queryFn: async () => { const shares = await client.readContract({...}); return client.readContract({...}); } })`
  where `client = useClient()` from `./tx`. `q.data`, `q.refetch()` as with wagmi.
- **Reads do not refresh by themselves.** Nothing on the page changes until you `refetch()`.
- **After a transaction**, `refetch()` every read on the page, not only the one you changed.
- **The network.** `Gate` gives `chainId`. If the app is for one network, show `<Only>` on any other.
- **A number's element** holds only the number and its unit: `<b data-test="rate">1.2511 ETH</b>`. Show 4 or more
  decimals for rates and token amounts; 2 for dollars.

## A whole app

"Pay someone in USDC on Base."

```tsx
import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, isAddress, parseUnits, type Address } from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals

export default function App() {
  return <Gate title="Pay">{({ address, chainId }) => (chainId === 8453 ? <Pay safe={address} /> : <Only app="Pay" nets={[8453]} />)}</Gate>;
}

function Pay({ safe }: { safe: Address }) {
  const bal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  let amount = 0n;
  try {
    amount = parseUnits(amt, 6); // string → bigint, no floats
  } catch {}
  const have = bal.data ?? 0n;
  const problem = !isAddress(to) ? "Enter an address." : amount <= 0n ? "Enter an amount." : amount > have ? "Not enough USDC." : null;

  async function pay() {
    setBusy(true);
    setMsg(null);
    try {
      await send([{ to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to as Address, amount] }) }]);
      setMsg({ ok: true, text: `Sent ${amt} USDC.` });
      setAmt("");
      await bal.refetch();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        You have <b data-test="balance">{formatUnits(have, 6)} USDC</b>
      </p>
      <Box placeholder="0x… address" value={to} onChange={e => setTo(e.target.value)} data-test="to" />
      <Box placeholder="0.00" inputMode="decimal" unit="USDC" value={amt} onChange={e => setAmt(e.target.value)} pill="Max" onPill={() => setAmt(formatUnits(have, 6))} data-test="amount" />
      {(to || amt) && problem && <p className="fine">{problem}</p>}
      <Go onClick={pay} busy={busy} disabled={!!problem} data-test="send">
        Pay
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}
```

---

# The app to build

Get a .eth name for the wallet, on Ethereum.

A box for the name. Say if it is free or taken, and what one year costs. Registering takes two signatures with a
wait between them: first "Start" (reserves it), then, when ENS allows, "Finish" (pays, registers for one year, points
the name at the wallet, and makes it the wallet's primary name). Show a progress bar during the wait. Show the
wallet's primary name.

Test names:
- `name`: the name input, without ".eth"
- `status`: says "available" or "taken"
- `price`: one year's price in USDC
- `start`: the first signature
- `finish`: the second signature; off until the wait is over
- `primary`: the wallet's primary name ("alice.eth"), empty or "none" when it has none
- `result`: where it says it worked, or the error
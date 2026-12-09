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
`useReadContracts` gives one `{ status, result }` per call: `r.data?.[0]?.result` (not `.data`), and
`status === "success"` when it worked.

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
- **Several reads in a row, or a fetch.** Use react-query (`import { useQuery } from "@tanstack/react-query"`, not
  from wagmi) with the client:
  `const q = useQuery({ queryKey: ["pos", vault, safe], queryFn: async () => { const shares = await client.readContract({...}); return client.readContract({...}); } })`
  where `client = useClient()` from `./tx`. `q.data`, `q.refetch()` as with wagmi.
- **`formatUnits(value, decimals)`.** The second argument is the token's decimals (18 for ETH, 6 for USDC), never how
  many digits to show. To show fewer digits: `Number(formatUnits(v, 18)).toFixed(4)`.
  It already drops trailing zeros ("1000", "0.5"). Do not trim zeros yourself: a regex like `/\.?0+$/` turns "1000" into "1".
- **What a read gives back.** It depends on the ABI's `outputs`:
  - one output that is a struct (`tuple` with named parts): an object. Use the names: `data.currentLiquidityRate`.
    `data[2]` is a type error.
  - two or more outputs: an array. Use the position: `data[1]`. `data.answer` is a type error, even if the
    outputs have names.
  - one plain output: just the value.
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

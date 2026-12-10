# Scaffold-ETH 2

The project is a stock Scaffold-ETH 2 app. Use what it ships.

## Wallet

```tsx
const { address, chainId } = useAccount();   // from "wagmi". 1 = Ethereum, 8453 = Base
if (!address) return <p className="p-4">Connecting…</p>;
```

The wallet connects by itself. `address` is undefined for a moment at the start.

## Reading

Any wagmi hook works and already goes through the wallet: `useBalance`, `useReadContract`, `useReadContracts`,
`usePublicClient`. Each returns `refetch`; call it after a transaction.
`useReadContracts` gives one `{ status, result }` per call: `r.data?.[0]?.result` (not `.data`), and
`status === "success"` when it worked.

```tsx
const bal = useBalance({ address });                              // ETH; bal.data?.value is a bigint
const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: address ? [address] : undefined, query: { enabled: !!address } });
```

`erc20Abi` comes from `viem`. For other contracts write the ABI in your file with viem's `parseAbi([...])`.
These contracts are not in `deployedContracts.ts`, so `useScaffoldReadContract` / `useScaffoldWriteContract` do not
know them: use wagmi's hooks with the address and ABI.

## Sending

```tsx
import { useSendTransaction, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const { writeContractAsync } = useWriteContract();
const { sendTransactionAsync } = useSendTransaction();
const writeTx = useTransactor();

await writeTx(() => writeContractAsync({ address: WETH, abi: wethAbi, functionName: "deposit", value: amount }));
await writeTx(() => sendTransactionAsync({ to, value }));           // plain ETH
```

`writeTx` shows Scaffold-ETH's toasts, waits until the transaction is on chain, and throws if the user cancels or it
fails.

## Several calls, signed once

When one action needs more than one call (approve then deposit; wrap then supply), send them together. The user
signs once, and either all of them happen or none. Never ask for two signatures in a row.

```tsx
import { encodeFunctionData, erc20Abi } from "viem";
import { sendBatch } from "~~/utils/safeBatch";

await sendBatch([
  { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [POOL, amount] }) },
  { to: POOL, data: encodeFunctionData({ abi: poolAbi, functionName: "supply", args: [USDC, amount, address, 0] }) },
]);
```

`sendBatch` waits until it is on chain and throws if the user cancels or it fails. It takes `value` too:
`{ to, data, value: amount }`. `useTransactor` is for a single call; do not wrap `sendBatch` in it.

## Parts

- `import { Address, AddressInput, Balance, EtherInput } from "@scaffold-ui/components";`
  - `<Address address={address} />` shows an address with its blockie.
  - `<AddressInput value={to} onChange={setTo} placeholder="0x…" />` an address box (takes ENS names too).
  - `<Balance address={address} />` ETH balance (click flips to USD). A test cannot read it: for a number a test
    reads, write your own element with viem's `formatEther` / `formatUnits`.
    They already drop trailing zeros ("1000", "0.5"). Do not trim zeros yourself: a regex like `/\.?0+$/` turns
    "1000" into "1".
  - `<EtherInput onValueChange={({ valueInEth }) => setAmt(valueInEth)} />` an ETH amount box.
  - These take no `data-test`. When a test name must sit on an input, use a plain
    `<input className="input input-bordered w-full" data-test="amount" … />`.
- `import { notification } from "~~/utils/scaffold-eth";` → `notification.success("…")`, `notification.error("…")`.
- Styling is Tailwind + daisyUI: `btn btn-primary`, `input input-bordered`, `card bg-base-100 shadow`, `stats`,
  `alert alert-error`, `loading loading-spinner`.

## Things that go wrong

- **Reads do not refresh by themselves.** After a transaction, `refetch()` every read on the page.
- **A read that needs another read.** `useReadContract({ ..., args: [shares ?? 0n], query: { enabled: shares !== undefined } })`.
- **The network.** If the app is for one network, show "This app works on Base." on any other.
- **A number's element** holds only the number and its unit: `<b data-test="rate">1.2511 ETH</b>`. Show 4 or more
  decimals for rates and token amounts; 2 for dollars.

## A whole app

"Pay someone in USDC on Base."

```tsx
"use client";

import { useState } from "react";
import { AddressInput } from "@scaffold-ui/components";
import type { NextPage } from "next";
import { type Address, erc20Abi, formatUnits, isAddress, parseUnits } from "viem";
import { useAccount, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const bal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: address ? [address] : undefined, query: { enabled: !!address } });
  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();
  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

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
      await writeTx(() => writeContractAsync({ address: USDC, abi: erc20Abi, functionName: "transfer", args: [to as Address, amount] }));
      setMsg({ ok: true, text: `Sent ${amt} USDC.` });
      setAmt("");
      await bal.refetch();
    } catch (e: any) {
      setMsg({ ok: false, text: /reject|denied|cancel/i.test(e?.message ?? "") ? "Cancelled." : (e?.shortMessage ?? e?.message ?? "It failed.") });   // the real reason, always: a bare "It failed." hides your own bugs from you
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 8453) return <p className="p-4">Pay works on Base.</p>;
  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <p>
        You have <b data-test="balance">{formatUnits(have, 6)} USDC</b>
      </p>
      <AddressInput value={to} onChange={setTo} placeholder="0x… address" />
      <input className="input input-bordered w-full" placeholder="0.00" inputMode="decimal" value={amt} onChange={e => setAmt(e.target.value)} data-test="amount" />
      {(to || amt) && problem && <p className="text-sm opacity-70">{problem}</p>}
      <button className="btn btn-primary" onClick={pay} disabled={busy || !!problem} data-test="send">
        {busy ? "Sign in your wallet…" : "Pay"}
      </button>
      <div data-test="result" className={msg && !msg.ok ? "text-error" : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;
```

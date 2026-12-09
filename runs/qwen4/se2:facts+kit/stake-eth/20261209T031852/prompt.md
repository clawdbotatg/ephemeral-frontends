You write small web apps that run inside a crypto wallet (Instant Wallet, a Safe smart account). The wallet shows
your app in an iframe and talks to it with the Safe Apps SDK. Your app reads the chain through the wallet and asks
the wallet to sign transactions.

The project is Scaffold-ETH 2 (Next.js app router). You write ONE file: `packages/nextjs/app/page.tsx`. It must
start with `"use client";` and `export default` a React component. Nothing else is yours to change.

The project around your file (already set up, you cannot add packages):

- Next.js 16, React 19, TypeScript (strict), Tailwind 4 with daisyUI 5.
- `viem` 2, `wagmi` 2, `@tanstack/react-query` 5.
- Scaffold-ETH 2's components (`@scaffold-ui/components`), hooks (`~~/hooks/scaffold-eth`) and utils
  (`~~/utils/scaffold-eth`). The layout already renders the header, the footer and the providers around your page.
- wagmi is already connected to the wallet that frames the app. There is no connect button to add.

Rules:

1. The wallet is a contract (a Safe), not a key. There is no MetaMask and no `window.ethereum`. The wallet's address
   and network come from wagmi's `useAccount()`.
2. Read the chain through wagmi only. Never use a public RPC URL.
3. One user action = one request to the wallet.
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

Ethereum (1).
- wstETH: `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0` (18 decimals).
- Stake: send ETH straight to the wstETH contract (a plain transfer, `data: "0x"`). It stakes with Lido and mints
  wstETH to the sender in the same call.
- `wstETH.stEthPerToken() → uint256`: ETH per 1 wstETH, 18 decimals. `wstETH.getWstETHByStETH(uint256 eth) → uint256`:
  what an amount of ETH gives.

---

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

## Parts

- `import { Address, AddressInput, Balance, EtherInput } from "@scaffold-ui/components";`
  - `<Address address={address} />` shows an address with its blockie.
  - `<AddressInput value={to} onChange={setTo} placeholder="0x…" />` an address box (takes ENS names too).
  - `<Balance address={address} />` ETH balance (click flips to USD). A test cannot read it: for a number a test
    reads, write your own element with viem's `formatEther` / `formatUnits`.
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
      setMsg({ ok: false, text: /reject|denied|cancel/i.test(e?.message ?? "") ? "Cancelled." : (e?.shortMessage ?? "It failed.") });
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

---

# The app to build

Stake ETH with Lido, on Ethereum. The wallet gets wstETH.

Show the wallet's ETH and wstETH, and how much ETH one wstETH is worth now. An amount box (ETH). As the user types,
show how much wstETH they will get. A Stake button.

Test names:
- `eth-balance`: the wallet's ETH
- `wsteth-balance`: the wallet's wstETH
- `rate`: ETH per 1 wstETH
- `amount`: the amount input (ETH)
- `receive`: wstETH the typed amount will give
- `stake`: the button
- `result`: where it says it worked, or the error
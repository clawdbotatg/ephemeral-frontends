import { useEffect, useState } from "react";
import {
  bytesToHex,
  concat,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  numberToHex,
  stringToBytes,
  type Address,
  type Hex,
} from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Progress, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

// ENS v2 on Ethereum mainnet (all verified on chain).
const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81"; // availability, commit, register. Pays in USDC.
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2"; // deploys the per-name resolver proxy.
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5"; // PermissionedResolver implementation.
const REVERSE: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb"; // reverse registrar, setName = primary name.
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe"; // universal resolver, read primary.
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 decimals.

const ZERO: Address = "0x0000000000000000000000000000000000000000";
const ZERO32: Hex = "0x0000000000000000000000000000000000000000000000000000000000000000";
const DURATION = 31536000n; // 365 days, in seconds.
const WAIT_MS = 63_000; // MIN_COMMITMENT_AGE is 60s, plus a 3s buffer.
const KEY = "ens-pending-v1";

function randomHex32(): Hex {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return bytesToHex(b);
}

const registrarAbi = [
  { type: "function", name: "isAvailable", stateMutability: "view", inputs: [{ name: "label", type: "string" }], outputs: [{ type: "bool" }] },
  {
    type: "function",
    name: "getRegisterPrice",
    stateMutability: "view",
    inputs: [
      { name: "label", type: "string" },
      { name: "duration", type: "uint64" },
      { name: "paymentToken", type: "address" },
    ],
    outputs: [{ name: "base", type: "uint256" }, { name: "premium", type: "uint256" }],
  },
  {
    type: "function",
    name: "makeCommitment",
    stateMutability: "pure",
    inputs: [
      { name: "label", type: "string" },
      { name: "owner", type: "address" },
      { name: "secret", type: "bytes32" },
      { name: "subregistry", type: "address" },
      { name: "resolver", type: "address" },
      { name: "duration", type: "uint64" },
      { name: "referrer", type: "bytes32" },
    ],
    outputs: [{ type: "bytes32" }],
  },
  { type: "function", name: "commit", stateMutability: "nonpayable", inputs: [{ name: "commitment", type: "bytes32" }], outputs: [] },
  {
    type: "function",
    name: "register",
    stateMutability: "nonpayable",
    inputs: [
      { name: "label", type: "string" },
      { name: "owner", type: "address" },
      { name: "secret", type: "bytes32" },
      { name: "subregistry", type: "address" },
      { name: "resolver", type: "address" },
      { name: "duration", type: "uint64" },
      { name: "paymentToken", type: "address" },
      { name: "referrer", type: "bytes32" },
    ],
    outputs: [{ type: "uint256" }],
  },
] as const;

const factoryAbi = [
  {
    type: "function",
    name: "predictProxyAddress",
    stateMutability: "view",
    inputs: [{ name: "sender", type: "address" }, { name: "salt", type: "uint256" }],
    outputs: [{ type: "address" }],
  },
  {
    type: "function",
    name: "deployProxy",
    stateMutability: "payable",
    inputs: [{ name: "implementation", type: "address" }, { name: "salt", type: "uint256" }, { name: "data", type: "bytes" }],
    outputs: [{ type: "address" }],
  },
] as const;

const resolverAbi = [
  {
    type: "function",
    name: "initialize",
    stateMutability: "nonpayable",
    inputs: [
      { name: "grants", type: "tuple[]", components: [{ name: "account", type: "address" }, { name: "roleBitmap", type: "uint256" }] },
      { name: "calls", type: "bytes[]" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "setAddress",
    stateMutability: "nonpayable",
    inputs: [{ name: "name", type: "bytes" }, { name: "coinType", type: "uint256" }, { name: "newAddress", type: "bytes" }],
    outputs: [],
  },
] as const;

const reverseAbi = [
  { type: "function", name: "setName", stateMutability: "nonpayable", inputs: [{ name: "name", type: "string" }], outputs: [{ type: "bytes32" }] },
] as const;

const universalAbi = [
  {
    type: "function",
    name: "reverse",
    stateMutability: "view",
    inputs: [{ name: "lookupAddress", type: "bytes" }, { name: "coinType", type: "uint256" }],
    outputs: [{ name: "primary", type: "string" }, { name: "resolver", type: "address" }, { name: "reverseResolver", type: "address" }],
  },
] as const;

type Pending = {
  label: string;
  secret: Hex;
  salt: Hex;
  resolver: Address;
  price: bigint;
  startedAt: number;
};

function loadPending(): Pending | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (typeof o?.label !== "string") return null;
    return { label: o.label, secret: o.secret, salt: o.salt, resolver: o.resolver, price: BigInt(o.price), startedAt: o.startedAt };
  } catch {
    return null;
  }
}

export default function App() {
  return (
    <Gate title="Get a .eth name">
      {({ address, chainId }) => (chainId === 1 ? <Main safe={address} /> : <Only app="Get a .eth name" nets={[1]} />)}
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(loadPending);
  const [now, setNow] = useState(() => Date.now());

  const label = name.trim().toLowerCase();
  const labelOk = label.length >= 3;

  // Availability, then price (price reverts for taken names, so it only runs when available).
  const availQ = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [label],
    query: { enabled: labelOk },
  });
  const priceQ = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [label, DURATION, USDC],
    query: { enabled: availQ.data === true },
  });
  const price = priceQ.data ? priceQ.data[0] + priceQ.data[1] : undefined;

  const usdcQ = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });

  // Primary name via the universal resolver; a revert (no record) means none.
  const primaryQ = useReadContract({
    address: UNIVERSAL,
    abi: universalAbi,
    functionName: "reverse",
    args: [safe, 60n],
  });
  const primary = primaryQ.data && !primaryQ.error ? primaryQ.data[0] : "";

  // Tick so the wait/progress and the Finish button update on their own.
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [pending]);

  const readyAt = pending ? pending.startedAt + WAIT_MS : 0;
  const canStart = labelOk && availQ.data === true && price !== undefined && !pending;
  const canFinish = pending !== null && now >= readyAt;
  const enoughUsdc = usdcQ.data === undefined || (pending === null || usdcQ.data >= pending.price);
  const balanceProblem = pending !== null && usdcQ.data !== undefined && usdcQ.data < pending.price ? "Not enough USDC to register." : null;
  const waitLeft = pending ? Math.max(0, readyAt - now) : 0;

  async function start() {
    if (!canStart || price === undefined) return;
    setBusy(true);
    setMsg(null);
    try {
      const secret = randomHex32();
      const salt = randomHex32();
      const resolver = await client.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [safe, BigInt(salt)],
      });
      const commitment = await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [label, safe, secret, ZERO, resolver, DURATION, ZERO32],
      });
      await send([
        { to: REGISTRAR, data: encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }) },
      ]);
      const p: Pending = { label, secret, salt, resolver, price, startedAt: Date.now() };
      localStorage.setItem(
        KEY,
        JSON.stringify({ ...p, price: p.price.toString() })
      );
      setPending(p);
      setNow(Date.now());
      setMsg({ ok: true, text: `Reserved "${label}.eth". Wait about a minute, then finish.` });
      await availQ.refetch();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (!pending || !canFinish || !enoughUsdc) return;
    setBusy(true);
    setMsg(null);
    try {
      const p = pending;
      // DNS wire form of "label.eth": <len><label><len=3>eth<0>.
      const labelHex = bytesToHex(stringToBytes(p.label));
      const dnsName = concat([
        numberToHex(p.label.length, { size: 1 }),
        labelHex,
        "0x03",
        bytesToHex(stringToBytes("eth")),
        "0x00",
      ]);
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [
          [{ account: safe, roleBitmap: (1n << 64n) - 1n }],
          [
            encodeFunctionData({
              abi: resolverAbi,
              functionName: "setAddress",
              args: [dnsName, 60n, safe],
            }),
          ],
        ],
      });
      const calls: Call[] = [
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REGISTRAR, p.price] }) },
        {
          to: FACTORY,
          data: encodeFunctionData({
            abi: factoryAbi,
            functionName: "deployProxy",
            args: [RESOLVER_IMPL, BigInt(p.salt), init],
          }),
        },
        {
          to: REGISTRAR,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "register",
            args: [p.label, safe, p.secret, ZERO, p.resolver, DURATION, USDC, ZERO32],
          }),
        },
        { to: REVERSE, data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [`${p.label}.eth`] }) },
      ];
      await send(calls);
      localStorage.removeItem(KEY);
      setPending(null);
      setMsg({ ok: true, text: `You own ${p.label}.eth and it is set as your primary name.` });
      await Promise.all([usdcQ.refetch(), primaryQ.refetch(), availQ.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  function cancelPending() {
    localStorage.removeItem(KEY);
    setPending(null);
    setMsg(null);
  }

  const status = !labelOk ? "" : availQ.data === true ? "available" : availQ.data === false ? "taken" : "checking…";

  return (
    <div className="stack">
      <h2>Get a .eth name</h2>
      <p className="fine">
        Primary name <b data-test="primary">{primary || "none"}</b>
      </p>
      <p className="fine">
        You have <b data-test="usdc-balance">{formatUnits(usdcQ.data ?? 0n, 6)} USDC</b>
      </p>

      <Box
        value={name}
        onChange={e => setName(e.target.value.trim().toLowerCase().replace(/\.eth$/, ""))}
        placeholder="yourname"
        data-test="name"
      />
      <p className="fine">
        <b data-test="status">{status}</b>
        {price !== undefined && (
          <>
            {" · "}
            <b data-test="price">{formatUnits(price, 6)} USDC</b> for one year
          </>
        )}
      </p>
      {labelOk && label.length < 3 && <p className="fine">At least 3 characters.</p>}
      {availQ.data === false && labelOk && <p className="fine">That name is taken. Try another.</p>}

      {!pending && (
        <Go onClick={start} busy={busy} disabled={!canStart} data-test="start">
          Start
        </Go>
      )}

      {pending && (
        <>
          <p className="fine">
            Reserving <b>{pending.label}.eth</b> · resolver {pending.resolver}
          </p>
          {waitLeft > 0 ? (
            <Progress startedAt={pending.startedAt} ms={WAIT_MS} label="Waiting for ENS" exact />
          ) : (
            <p className="fine">The wait is over. Finish to register.</p>
          )}
          {balanceProblem && <p className="err">{balanceProblem}</p>}
          <Go onClick={finish} busy={busy} disabled={!canFinish || !enoughUsdc} data-test="finish">
            Finish
          </Go>
          <White onClick={cancelPending} data-test="cancel">
            Cancel reservation
          </White>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

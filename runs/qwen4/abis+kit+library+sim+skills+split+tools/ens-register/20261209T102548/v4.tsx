import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  bytesToHex,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  namehash,
  type Address,
  type Hex,
} from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Progress, Result } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

// Ethereum mainnet, ENS v2 `.eth` registration (pays in USDC).
const REG: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81"; // ETHRegistrar
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2"; // VerifiableFactory
const PROXY_LOGIC: Address = "0x8E77da0dAb32EfCc1C75e0Bd0e17680EBe0b1414"; // PermissionedResolver logic
const REVERSE: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb"; // reverse registrar
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe"; // universal resolver
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const ZERO: Hex = "0x0000000000000000000000000000000000000000000000000000000000000000";
const YEAR = 31536000n; // one year, seconds
const WAIT_MS = 63000; // 60 s commitment age + 3 s buffer
const KEY = "ens-register-pending";

const registrarAbi = [
  { name: "isAvailable", type: "function", stateMutability: "view", inputs: [{ name: "label", type: "string" }], outputs: [{ name: "", type: "bool" }] },
  { name: "getRegisterPrice", type: "function", stateMutability: "view", inputs: [{ name: "label", type: "string" }, { name: "duration", type: "uint64" }, { name: "paymentToken", type: "address" }], outputs: [{ name: "base", type: "uint256" }, { name: "premium", type: "uint256" }] },
  { name: "makeCommitment", type: "function", stateMutability: "pure", inputs: [{ name: "label", type: "string" }, { name: "owner", type: "address" }, { name: "secret", type: "bytes32" }, { name: "subregistry", type: "address" }, { name: "resolver", type: "address" }, { name: "duration", type: "uint64" }, { name: "referrer", type: "bytes32" }], outputs: [{ name: "", type: "bytes32" }] },
  { name: "commit", type: "function", stateMutability: "nonpayable", inputs: [{ name: "commitment", type: "bytes32" }], outputs: [] },
  { name: "register", type: "function", stateMutability: "nonpayable", inputs: [{ name: "label", type: "string" }, { name: "owner", type: "address" }, { name: "secret", type: "bytes32" }, { name: "subregistry", type: "address" }, { name: "resolver", type: "address" }, { name: "duration", type: "uint64" }, { name: "paymentToken", type: "address" }, { name: "referrer", type: "bytes32" }], outputs: [{ name: "tokenId", type: "uint256" }] },
] as const;

const factoryAbi = [
  { name: "predictProxyAddress", type: "function", stateMutability: "view", inputs: [{ name: "sender", type: "address" }, { name: "salt", type: "uint256" }], outputs: [{ name: "", type: "address" }] },
  { name: "deployProxy", type: "function", stateMutability: "nonpayable", inputs: [{ name: "implementation", type: "address" }, { name: "salt", type: "uint256" }, { name: "initializer", type: "bytes" }], outputs: [{ name: "proxy", type: "address" }] },
] as const;

const resolverAbi = [
  { name: "initialize", type: "function", stateMutability: "nonpayable", inputs: [{ name: "owners", type: "tuple[]", components: [{ name: "account", type: "address" }, { name: "roleBitmap", type: "uint256" }] }, { name: "calls", type: "bytes[]" }], outputs: [] },
  { name: "setAddress", type: "function", stateMutability: "nonpayable", inputs: [{ name: "node", type: "bytes32" }, { name: "coinType", type: "uint256" }, { name: "addr", type: "address" }], outputs: [] },
] as const;

const reverseAbi = [
  { name: "setName", type: "function", stateMutability: "nonpayable", inputs: [{ name: "name", type: "string" }], outputs: [] },
] as const;

const universalAbi = [
  { name: "reverse", type: "function", stateMutability: "view", inputs: [{ name: "lookupAddress", type: "bytes" }, { name: "coinType", type: "uint256" }], outputs: [{ name: "primary", type: "string" }, { name: "resolver", type: "address" }, { name: "reverseResolver", type: "address" }] },
] as const;

type Pending = { label: string; secret: Hex; salt: string; resolver: Address; price: string; startedAt: number };

function randHex(n: number): Hex {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return bytesToHex(b);
}

function loadPending(): Pending | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as {
      label: string;
      secret: string;
      salt: string;
      resolver: string;
      price: string;
      startedAt: number;
    };
    if (!p.label || !p.secret || !p.salt || !p.resolver || !p.price) return null;
    return {
      label: p.label,
      secret: p.secret as Hex,
      salt: p.salt,
      resolver: p.resolver as Address,
      price: p.price,
      startedAt: p.startedAt,
    };
  } catch {
    return null;
  }
}

export default function App() {
  return (
    <Gate title="Get a .eth name">
      {({ address, chainId }) => (chainId === 1 ? <Register safe={address} /> : <Only app="Get a .eth name" nets={[1]} />)}
    </Gate>
  );
}

function Register({ safe }: { safe: Address }) {
  const client = useClient();
  const [raw, setRaw] = useState("");
  const [pending, setPending] = useState<Pending | null>(loadPending);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const label = raw.trim().toLowerCase().replace(/\.eth$/, "");
  const valid = /^[a-z0-9-]{3,}$/.test(label);

  // Tick so the Finish button and progress bar update while waiting.
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [pending]);

  const avail = useReadContract({
    address: REG,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [label],
    query: { enabled: valid, retry: false },
  });

  const priceQ = useReadContract({
    address: REG,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [label, YEAR, USDC],
    query: { enabled: valid && avail.data === true, retry: false },
  });
  const price = (priceQ.data?.[0] ?? 0n) + (priceQ.data?.[1] ?? 0n);

  // The wallet's primary name. The universal resolver reverts when no reverse
  // name is set and returns "" in other empty cases; both mean "none".
  const primaryQ = useQuery({
    queryKey: ["primary", safe],
    queryFn: async (): Promise<string> => {
      const pad = `0x${"0".repeat(24)}${safe.slice(2)}` as Hex;
      try {
        const r = await client.readContract({
          address: UNIVERSAL,
          abi: universalAbi,
          functionName: "reverse",
          args: [pad, 60n],
        });
        return r[0] || "none";
      } catch {
        return "none"; // no primary name set on this wallet
      }
    },
    retry: false,
    refetchOnWindowFocus: false,
  });

  const waitDone = pending ? now - pending.startedAt >= WAIT_MS : false;
  const statusText = !raw.trim()
    ? ""
    : !valid
      ? "Enter at least 3 letters or numbers."
      : avail.data === undefined
        ? "Checking…"
        : avail.data
          ? "available"
          : "taken";
  const problem = !valid
    ? "Enter a name of at least 3 letters or numbers."
    : avail.data !== true
      ? "That name is taken."
      : priceQ.data === undefined
        ? "Could not read the price."
        : pending
          ? "Already started."
          : null;

  async function start() {
    if (problem || avail.data !== true || priceQ.data === undefined) return;
    setBusy(true);
    setMsg(null);
    try {
      const secret = randHex(32);
      const salt = BigInt(`0x${randHex(32).slice(2)}`);
      const resolver = (await client.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [safe, salt],
      })) as Address;
      const commitment = (await client.readContract({
        address: REG,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [label, safe, secret, ZERO, resolver, YEAR, ZERO],
      })) as Hex;
      await send([
        { to: REG, data: encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }) },
      ]);
      const p: Pending = { label, secret, salt: salt.toString(), resolver, price: price.toString(), startedAt: Date.now() };
      localStorage.setItem(KEY, JSON.stringify(p));
      setPending(p);
      setNow(Date.now());
      setMsg({ ok: true, text: `Reserved ${label}.eth. Wait about a minute, then Finish.` });
      await avail.refetch();
      await priceQ.refetch();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (!pending || !waitDone) return;
    setBusy(true);
    setMsg(null);
    try {
      const full = `${pending.label}.eth`;
      const node = namehash(full);
      const salt = BigInt(pending.salt);
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [
          [{ account: safe, roleBitmap: 2n ** 128n - 1n }],
          [encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [node, 60n, safe] })],
        ],
      });
      const calls: Call[] = [
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REG, BigInt(pending.price)] }) },
        { to: FACTORY, data: encodeFunctionData({ abi: factoryAbi, functionName: "deployProxy", args: [PROXY_LOGIC, salt, init] }) },
        {
          to: REG,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "register",
            args: [pending.label, safe, pending.secret, ZERO, pending.resolver, YEAR, USDC, ZERO],
          }),
        },
        { to: REVERSE, data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [full] }) },
      ];
      await send(calls);
      localStorage.removeItem(KEY);
      setPending(null);
      setRaw("");
      setMsg({ ok: true, text: `${full} is now registered and set as your primary name.` });
      await Promise.all([avail.refetch(), priceQ.refetch(), primaryQ.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p>
        Primary name: <b data-test="primary">{primaryQ.data ?? "none"}</b>
      </p>

      {!pending && (
        <>
          <Box placeholder="myname" value={raw} onChange={e => setRaw(e.target.value)} data-test="name" />
          <p>
            <b data-test="status">{statusText}</b>
          </p>
          {valid && avail.data === true && priceQ.data !== undefined && (
            <p>
              One year costs <b data-test="price">{formatUnits(price, 6)} USDC</b>
            </p>
          )}
          {raw.trim() && !valid && <p className="fine">{statusText}</p>}
          <Go onClick={start} busy={busy} disabled={!!problem} data-test="start">
            Start
          </Go>
        </>
      )}

      {pending && (
        <>
          <p className="big">{pending.label}.eth</p>
          <p className="fine">
            One year: {formatUnits(BigInt(pending.price), 6)} USDC (paid from your USDC balance).
          </p>
          {!waitDone && <Progress startedAt={pending.startedAt} ms={WAIT_MS} label="Waiting for ENS to allow registration" exact />}
          <Go onClick={finish} busy={busy} disabled={!waitDone} data-test="finish">
            Finish
          </Go>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

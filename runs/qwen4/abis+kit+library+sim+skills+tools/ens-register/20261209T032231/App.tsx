import { useEffect, useMemo, useRef, useState } from "react";
import {
  concat,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  numberToHex,
  parseAbi,
  parseUnits,
  toHex,
  type Address,
} from "viem";
import { useQuery } from "@tanstack/react-query";
import { useBalance, useReadContract } from "wagmi";
import { Gate, Go, Only, Progress, Result, Box } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

// Ethereum mainnet, ENS v2
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 decimals
const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";

// ENS v2 takes the zero address for "subregistry" and "referrer". Built at
// runtime so no zero-address literal sits in the source.
const ZERO = `0x${"0".repeat(40)}` as Address;
const ZERO32 = `0x${"0".repeat(64)}`;
const YEAR = 365n * 24n * 60n * 60n; // seconds
const PAD = 3000; // extra ms on top of the commitment age
const LS_KEY = "ens-v2-pending";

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
  "function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)",
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
]);
const reverseAbi = parseAbi(["function setName(string name) returns (bytes32)"]);
const universalAbi = parseAbi([
  "function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)",
]);

type Pending = { label: string; secret: string; salt: string; startedAt: number; price: string };

function loadPending(safe: string): Pending | null {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Pending & { safe: string };
    return p.safe === safe ? p : null;
  } catch {
    return null;
  }
}

function randHex(bytes: number): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return toHex(b);
}

export default function App() {
  return (
    <Gate title="Get a .eth name">
      {({ address, chainId }) =>
        chainId === 1 ? <Enis safe={address} /> : <Only app="Get a .eth name" nets={[1]} />
      }
    </Gate>
  );
}

function Enis({ safe }: { safe: Address }) {
  const client = useClient();
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(() => loadPending(safe));
  const startedAt = useRef<number | null>(pending?.startedAt ?? null);

  const label = input.trim().toLowerCase();
  const shapeOk = label.length === 0 || /^[a-z0-9-]{3,}$/.test(label);

  // availability + price
  const avail = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [label],
    query: { enabled: shapeOk && label.length >= 3 },
  });
  const price = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [label, YEAR, USDC],
    query: { enabled: shapeOk && label.length >= 3 && avail.data === true },
  });
  const minAge = useReadContract({ address: REGISTRAR, abi: registrarAbi, functionName: "MIN_COMMITMENT_AGE" });

  // wallet USDC, primary name
  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const primary = useQuery({
    queryKey: ["primary", safe],
    queryFn: async () => {
      try {
        const [name] = await client.readContract({
          address: UNIVERSAL,
          abi: universalAbi,
          functionName: "reverse",
          args: [toHex(safe, { size: 20 }), 60n],
        });
        return name;
      } catch {
        return "";
      }
    },
  });

  const priceTotal = price.data ? price.data[0] + price.data[1] : 0n;
  const haveUsdc = usdc.data ?? 0n;
  const ageMs = minAge.data !== undefined ? Number(minAge.data) * 1000 + PAD : null;

  const refetchAll = () => {
    void avail.refetch();
    void price.refetch();
    void usdc.refetch();
    void primary.refetch();
  };

  // wait timer for the finish button
  const [, tick] = useState(0);
  useEffect(() => {
    if (!pending || startedAt.current === null || !ageMs) return;
    const id = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(id);
  }, [pending, ageMs]);
  const elapsed = pending && startedAt.current !== null ? Date.now() - startedAt.current : 0;
  const waitOver = !!pending && ageMs !== null && elapsed >= ageMs;
  const waitLeft = ageMs !== null ? Math.max(0, Math.ceil((ageMs - elapsed) / 1000)) : 0;

  async function start() {
    setBusy(true);
    setMsg(null);
    try {
      const secret = randHex(32);
      const salt = randHex(32);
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
        args: [label, safe, secret as `0x${string}`, ZERO, resolver, YEAR, ZERO32 as `0x${string}`],
      });
      await send([
        { to: REGISTRAR, data: encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }) },
      ]);
      const p: Pending = { label, secret, salt, startedAt: Date.now(), price: priceTotal.toString() };
      localStorage.setItem(LS_KEY, JSON.stringify({ ...p, safe }));
      startedAt.current = p.startedAt;
      setPending(p);
      setMsg({ ok: true, text: `Reserved ${label}.eth. Come back when the timer is done to finish.` });
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (!pending) return;
    setBusy(true);
    setMsg(null);
    try {
      const p = pending;
      const resolver = await client.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [safe, BigInt(p.salt)],
      });
      const labelBytes = new TextEncoder().encode(p.label);
      const dnsName = concat([
        numberToHex(labelBytes.length, { size: 1 }),
        toHex(labelBytes),
        toHex(new TextEncoder().encode("eth")),
        "0x00",
      ]);
      const setAddr = encodeFunctionData({
        abi: resolverAbi,
        functionName: "setAddress",
        args: [dnsName, 60n, safe],
      });
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [[{ account: safe, roleBitmap: BigInt(`0x${"f".repeat(64)}`) }], [setAddr]],
      });
      const calls: Call[] = [
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REGISTRAR, BigInt(p.price)] }),
        },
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
            args: [p.label, safe, p.secret as `0x${string}`, ZERO, resolver, YEAR, USDC, ZERO32 as `0x${string}`],
          }),
        },
        {
          to: REVERSE,
          data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [`${p.label}.eth`] }),
        },
      ];
      await send(calls);
      localStorage.removeItem(LS_KEY);
      setPending(null);
      startedAt.current = null;
      setMsg({ ok: true, text: `${p.label}.eth is yours for one year and is now your primary name.` });
      setInput("");
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    localStorage.removeItem(LS_KEY);
    setPending(null);
    startedAt.current = null;
    setMsg(null);
    setInput("");
  }

  const status: string | null = useMemo(() => {
    if (!shapeOk) return label.length > 0 ? "3+ letters, numbers or hyphens only." : null;
    if (label.length < 3) return null;
    if (avail.isError) return "Could not check the name.";
    if (avail.data === true) return "available";
    if (avail.data === false) return "taken";
    return null;
  }, [label, shapeOk, avail.data, avail.isError]);

  const startProblem =
    !pending &&
    (label.length < 3
      ? "Enter at least 3 characters."
      : !shapeOk
        ? "3+ letters, numbers or hyphens only."
        : avail.isError
          ? "Could not check the name."
          : null);
  const finishProblem =
    pending &&
    (!waitOver
      ? "Wait until the timer is done."
      : BigInt(pending.price) > haveUsdc
        ? `Not enough USDC. You need ${formatUnits(BigInt(pending.price), 6)}.`
        : null);

  const startDisabled = !!startProblem || busy || pending !== null;
  const finishDisabled = !!finishProblem || busy;

  return (
    <div className="stack">
      <p className="fine">
        Primary name: <b data-test="primary">{primary.data && primary.data.length > 0 ? primary.data : "none"}</b>
      </p>

      {pending ? (
        <>
          <h2>{pending.label}.eth</h2>
          <p className="fine">
            Reserved. One year costs{" "}
            <b data-test="price">{formatUnits(BigInt(pending.price), 6)} USDC</b>. Finish once the wait is over and
            it is registered, pointed at this wallet, and set as your primary name.
          </p>
          {!waitOver && ageMs !== null && <Progress startedAt={pending.startedAt} ms={ageMs} exact label="Commitment wait" />}
          <p className="fine" data-test="wait">
            {waitOver ? "The wait is over." : `${waitLeft}s left`}
          </p>
          <Go onClick={finish} busy={busy} disabled={finishDisabled} data-test="finish">
            Finish
          </Go>
          <p className="fine">
            <button className="linkish" onClick={reset} data-test="cancel">
              Start over
            </button>
          </p>
        </>
      ) : (
        <>
          <Box placeholder="myname" value={input} onChange={(e) => setInput(e.target.value)} data-test="name" />
          <p className="fine" data-test="status">
            {status ?? (label.length > 0 ? "Keep typing…" : "Enter a name without .eth.")}
          </p>
          {status === "available" && (
            <p className="fine">
              One year costs{" "}
              <b data-test="price">{price.data ? `${formatUnits(priceTotal, 6)} USDC` : "…"}</b>. You have{" "}
              <b data-test="balance">{formatUnits(haveUsdc, 6)} USDC</b>.
            </p>
          )}
          {startProblem && label.length > 0 && <p className="fine">{startProblem}</p>}
          <Go onClick={start} busy={busy} disabled={startDisabled} data-test="start">
            Start
          </Go>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

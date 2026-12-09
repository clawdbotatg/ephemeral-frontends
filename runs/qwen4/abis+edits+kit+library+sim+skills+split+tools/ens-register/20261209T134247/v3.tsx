import { useEffect, useState } from "react";
import {
  concat,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  hexToBytes,
  numberToHex,
  parseAbi,
  stringToHex,
  type Address,
  type Hex,
} from "viem";
import { useBalance, useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, Net, Only, Progress, Result, Rows, Row, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const REG: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIV: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

const ZERO_ADDR = "0x0000000000000000000000000000000000000000" as Address;
const ZERO_HASH = "0x0000000000000000000000000000000000000000000000000000000000000000" as Hex;
const DURATION = 365n * 24n * 60n * 60n; // 1 year
const ALL_ROLES = BigInt("0x" + "1".repeat(64));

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
const universalAbi = parseAbi([
  "function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)",
]);

const STORE = "ens-v2-pending";

function randBytes(n: number): Hex {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return `0x${Array.from(b, x => x.toString(16).padStart(2, "0")).join("")}` as Hex;
}

type Pending = {
  label: string;
  secret: Hex;
  salt: Hex;
  resolver: Address;
  startedAt: number;
  ms: number;
  price: bigint;
};

function loadPending(): Pending | null {
  try {
    const raw = localStorage.getItem(STORE);
    if (!raw) return null;
    const p = JSON.parse(raw) as Pending;
    if (!p?.label || !p?.secret || !p?.salt || !p?.resolver) return null;
    return { ...p, price: BigInt(p.price) };
  } catch {
    return null;
  }
}
function savePending(p: Pending | null) {
  try {
    if (p) localStorage.setItem(STORE, JSON.stringify(p));
    else localStorage.removeItem(STORE);
  } catch {}
}

export default function App() {
  return (
    <Gate title="Get a .eth name">
      {({ address, chainId }) =>
        chainId === 1 ? <Names safe={address} chainId={chainId} /> : <Only app="Get a .eth name" nets={[1]} />
      }
    </Gate>
  );
}

function Names({ safe, chainId }: { safe: Address; chainId: number }) {
  const client = useClient();
  const [typed, setTyped] = useState("");
  const label = typed.trim().toLowerCase().replace(/\.eth$/, "");
  const shape = /^[a-z0-9-]{3,}$/.test(label);

  const [pending, setPending] = useState<Pending | null>(() => loadPending());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const avail = useReadContract({
    address: REG,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [label],
    query: { enabled: shape },
  });
  const age = useReadContract({ address: REG, abi: registrarAbi, functionName: "MIN_COMMITMENT_AGE" });
  const price = useReadContract({
    address: REG,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [label, DURATION, USDC],
    query: { enabled: shape && avail.data === true },
  });
  const bal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const eth = useBalance({ address: safe });

  const primaryQ = useQuery({
    queryKey: ["primary", safe],
    queryFn: async () => {
      try {
        const r = (await client.readContract({
          address: UNIV,
          abi: universalAbi,
          functionName: "reverse",
          args: [safe, 60n],
        })) as unknown as readonly [string, Address, Address];
        return r[0] ?? "";
      } catch {
        return "";
      }
    },
    staleTime: 0,
  });

  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [pending]);

  const priceVal = price.data ? price.data[0] + price.data[1] : pending?.price ?? null;
  const have = bal.data ?? 0n;
  const elapsed = !!pending && now >= pending.startedAt + pending.ms;
  const secondsLeft = pending ? Math.max(0, Math.ceil((pending.startedAt + pending.ms - now) / 1000)) : 0;

  const startProblem = !shape
    ? "Type a name of 3 or more letters, digits or dashes."
    : avail.data === false
      ? "That name is taken."
      : avail.data === undefined
        ? null
        : priceVal === null
          ? "Price not known yet."
          : have < priceVal
            ? `Not enough USDC. You have ${formatUnits(have, 6)} USDC, it costs ${formatUnits(priceVal, 6)}.`
            : null;

  const finishProblem =
    !pending || !elapsed || priceVal === null || have < priceVal
      ? !pending
        ? "Start first."
        : !elapsed
          ? `Wait ${secondsLeft}s.`
          : priceVal === null
            ? "Price not known yet."
            : `Not enough USDC. You have ${formatUnits(have, 6)} USDC, it costs ${formatUnits(priceVal, 6)}.`
      : null;

  async function refreshAll() {
    await Promise.all([avail.refetch(), price.refetch(), bal.refetch(), eth.refetch(), primaryQ.refetch()]);
  }

  async function start() {
    if (startProblem || pending || !shape) return;
    setBusy(true);
    setMsg(null);
    try {
      const secret = randBytes(32);
      const salt = randBytes(32);
      const resolver = (await client.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [safe, BigInt(salt)],
      })) as Address;
      const commitment = (await client.readContract({
        address: REG,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [label, safe, secret, ZERO_ADDR, resolver, DURATION, ZERO_HASH],
      })) as Hex;
      await send([
        { to: REG, data: encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }) },
      ]);
      const ms = Number(age.data ?? 60n) * 1000 + 3000;
      const p: Pending = {
        label,
        secret,
        salt,
        resolver,
        startedAt: Date.now(),
        ms,
        price: priceVal ?? 0n,
      };
      savePending(p);
      setPending(p);
      setNow(Date.now());
      setMsg({ ok: true, text: `Reserved ${label}.eth. Come back in a minute to finish.` });
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (!pending || finishProblem || priceVal === null) return;
    setBusy(true);
    setMsg(null);
    try {
      const labelBytes = hexToBytes(stringToHex(pending.label));
      const dnsName = concat([
        numberToHex(labelBytes.length, { size: 1 }),
        stringToHex(pending.label),
        "0x03",
        "0x657468",
        "0x00",
      ]);
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [
          [{ account: safe, roleBitmap: ALL_ROLES }],
          [encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dnsName, 60n, safe] })],
        ],
      });
      const calls: Call[] = [
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REG, priceVal] }) },
        {
          to: FACTORY,
          data: encodeFunctionData({
            abi: factoryAbi,
            functionName: "deployProxy",
            args: [RESOLVER_IMPL, BigInt(pending.salt), init],
          }),
        },
        {
          to: REG,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "register",
            args: [pending.label, safe, pending.secret, ZERO_ADDR, pending.resolver, DURATION, USDC, ZERO_HASH],
          }),
        },
        {
          to: REVERSE,
          data: encodeFunctionData({
            abi: reverseAbi,
            functionName: "setName",
            args: [`${pending.label}.eth`],
          }),
        },
      ];
      await send(calls);
      savePending(null);
      setPending(null);
      setMsg({ ok: true, text: `${pending.label}.eth is yours and points at this wallet.` });
      setTyped("");
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  function restart() {
    savePending(null);
    setPending(null);
    setMsg(null);
  }

  const status = !shape
    ? label === ""
      ? ""
      : "Type 3 or more characters."
    : avail.data === true
      ? "available"
      : avail.data === false
        ? "taken"
        : "…";

  const primary = primaryQ.data || "none";

  return (
    <div className="stack">
      <Net chainId={chainId} />
      <p className="fine">
        Wallet <b>{safe}</b>
      </p>
      <Rows>
        <Row title="Primary name" right={primary} data-test="primary-row" />
        <Row title="ETH balance" right={`${formatUnits(eth.data?.value ?? 0n, 18)} ETH`} data-test="eth-balance-row" />
        <Row title="USDC balance" right={`${formatUnits(have, 6)} USDC`} data-test="balance-row" />
      </Rows>

      <Box
        placeholder="myname"
        value={typed}
        onChange={e => setTyped(e.target.value)}
        data-test="name"
      />
      <p>
        <b data-test="status">{status}</b>
      </p>
      {shape && avail.data === true && priceVal !== null && (
        <p className="fine">
          One year costs <b data-test="price">{formatUnits(priceVal, 6)} USDC</b>
        </p>
      )}

      {!pending ? (
        <Go onClick={start} busy={busy} disabled={!!startProblem} data-test="start">
          Start
        </Go>
      ) : (
        <>
          <p className="fine">
            Reserved <b>{pending.label}.eth</b> — wait for the commitment age, then pay.
          </p>
          {!elapsed && <Progress startedAt={pending.startedAt} ms={pending.ms} label="Waiting for the commitment" exact />}
          <Go onClick={finish} busy={busy} disabled={!!finishProblem} data-test="finish">
            Finish
          </Go>
          <White onClick={restart} data-test="restart">
            Start over
          </White>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

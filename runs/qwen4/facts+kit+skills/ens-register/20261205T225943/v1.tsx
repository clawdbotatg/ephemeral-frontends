import { useEffect, useState } from "react";
import {
  concat,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  numberToHex,
  parseAbi,
  stringToBytes,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Only, Progress, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const REG: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE_REG: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

const ZERO_HASH = `0x${"0".repeat(64)}` as Hex;
const ALL_ROLES = BigInt(`0x${"1".repeat(64)}`);
const DURATION = 365n * 24n * 60n * 60n;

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

type Pending = {
  label: string;
  secret: Hex;
  salt: string; // decimal string, exact bigint
  resolver: Address;
  price: string; // decimal string, USDC base units
  startedAt: number;
  ms: number;
};

const KEY = (safe: string) => `ens-v2-pending:${safe.toLowerCase()}`;

function loadPending(safe: Address): Pending | null {
  try {
    const s = localStorage.getItem(KEY(safe));
    if (!s) return null;
    const p = JSON.parse(s) as Pending;
    if (!p || typeof p.label !== "string" || typeof p.salt !== "string" || typeof p.price !== "string") return null;
    if (typeof p.startedAt !== "number" || typeof p.ms !== "number") return null;
    return p;
  } catch {
    return null;
  }
}

function randHex(n: number): Hex {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return `0x${s}` as Hex;
}

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/;

function labelError(label: string): string | null {
  if (label.length === 0) return null;
  if (label.length < 3) return "Names are 3 characters or more.";
  if (label.length > 63) return "That name is too long.";
  if (!LABEL_RE.test(label)) return "Use letters, numbers and hyphens, not at the start or end.";
  return null;
}

function dnsNameOf(label: string): Hex {
  const b = stringToBytes(label);
  return concat([
    numberToHex(b.length, { size: 1 }),
    toHex(b),
    "0x03",
    toHex(stringToBytes("eth")),
    "0x00",
  ] as readonly [Hex, Hex, Hex, Hex, Hex]);
}

export default function App() {
  return (
    <Gate title="Get a .eth name">
      {({ address, chainId }) =>
        chainId === 1 ? <Register safe={address} /> : <Only app="Get a .eth name" nets={[1]} />
      }
    </Gate>
  );
}

function Register({ safe }: { safe: Address }) {
  const client = useClient();

  const [raw, setRaw] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(() => loadPending(safe));
  const [now, setNow] = useState(() => Date.now());

  const ageQ = useReadContract({
    address: REG,
    abi: registrarAbi,
    functionName: "MIN_COMMITMENT_AGE",
    query: { retry: false },
  });

  useEffect(() => {
    if (!pending) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [pending]);

  const label = raw.trim().toLowerCase().replace(/\.eth$/, "");
  const bad = labelError(label);
  const shaped = bad === null && label.length > 0;

  const availQ = useReadContract({
    address: REG,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [label],
    query: { enabled: shaped, retry: false },
  });
  const avail = availQ.data === true;

  const priceQ = useReadContract({
    address: REG,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [label, DURATION, USDC],
    query: { enabled: shaped && avail, retry: false },
  });
  const price = priceQ.data ? priceQ.data[0] + priceQ.data[1] : undefined;

  const usdcQ = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const ethQ = useBalance({ address: safe });
  const revQ = useReadContract({
    address: UNIVERSAL,
    abi: universalAbi,
    functionName: "reverse",
    args: [safe, 60n],
    query: { retry: false },
  });

  const have = usdcQ.data ?? 0n;
  const primaryName = revQ.data?.primary ?? "";
  const ethBal = ethQ.data?.value ?? 0n;

  const statusText = !shaped
    ? ""
    : availQ.isError
      ? "unknown"
      : avail
        ? "available"
        : availQ.data === false
          ? "taken"
          : "checking…";

  const ageMs = Number((ageQ.data ?? 60n) * 1000n);
  const waitDone = pending ? now >= pending.startedAt + pending.ms : false;
  const pendingTotal = pending ? BigInt(pending.price) : 0n;
  const short = pendingTotal > have;

  async function refresh() {
    await Promise.all([
      availQ.refetch(),
      priceQ.refetch(),
      usdcQ.refetch(),
      ethQ.refetch(),
      revQ.refetch(),
      ageQ.refetch(),
    ]);
  }

  async function start() {
    if (busy || pending || !shaped || !avail || price === undefined) return;
    setBusy(true);
    setMsg(null);
    try {
      const secret = randHex(32);
      const salt = BigInt(randHex(32));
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
        args: [label, safe, secret, zeroAddress, resolver, DURATION, ZERO_HASH],
      })) as Hex;
      await send([
        { to: REG, data: encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }) },
      ]);
      let age = 60n;
      try {
        age = (await client.readContract({
          address: REG,
          abi: registrarAbi,
          functionName: "MIN_COMMITMENT_AGE",
        })) as bigint;
      } catch {}
      const p: Pending = {
        label,
        secret,
        salt: salt.toString(),
        resolver,
        price: price.toString(),
        startedAt: Date.now(),
        ms: Number(age * 1000n) + 3000,
      };
      try {
        localStorage.setItem(KEY(safe), JSON.stringify(p));
      } catch {}
      setPending(p);
      setNow(Date.now());
      setMsg({ ok: true, text: `Committed ${label}.eth — wait for ENS, then finish.` });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (busy || !pending || !waitDone) return;
    const p = pending;
    const total = BigInt(p.price);
    setBusy(true);
    setMsg(null);
    try {
      if (total > (usdcQ.data ?? 0n)) {
        setMsg({ ok: false, text: `You need ${formatUnits(total, 6)} USDC to finish.` });
        return;
      }
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [
          [{ account: safe, roleBitmap: ALL_ROLES }],
          [
            encodeFunctionData({
              abi: resolverAbi,
              functionName: "setAddress",
              args: [dnsNameOf(p.label), 60n, safe],
            }),
          ],
        ],
      });
      const calls: Call[] = [
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REG, total] }),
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
          to: REG,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "register",
            args: [p.label, safe, p.secret, zeroAddress, p.resolver, DURATION, USDC, ZERO_HASH],
          }),
        },
        {
          to: REVERSE_REG,
          data: encodeFunctionData({
            abi: reverseAbi,
            functionName: "setName",
            args: [`${p.label}.eth`],
          }),
        },
      ];
      await send(calls);
      try {
        localStorage.removeItem(KEY(safe));
      } catch {}
      setPending(null);
      setRaw("");
      setMsg({ ok: true, text: `${p.label}.eth is yours and is the primary name.` });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    try {
      localStorage.removeItem(KEY(safe));
    } catch {}
    setPending(null);
    setMsg(null);
    void refresh();
  }

  const canStart = shaped && avail && price !== undefined && !busy && !pending;

  return (
    <div className="stack">
      <p className="fine">
        You have <b data-test="usdc">{formatUnits(have, 6)} USDC</b> and{" "}
        <b data-test="eth">{formatUnits(ethBal / 10n ** 13n, 5)} ETH</b>
      </p>
      {ethBal < 10n ** 14n && (
        <p className="fine">Send a little ETH to this wallet first — gas is paid in ETH.</p>
      )}
      <p className="fine">
        Primary name <b data-test="primary">{primaryName || "none"}</b>
      </p>

      {pending ? (
        <>
          <h2>{pending.label}.eth is committed</h2>
          <p className="fine">
            ENS makes you wait after a commitment. Finish pays{" "}
            <b data-test="price">{formatUnits(pendingTotal, 6)} USDC</b> for one year, points the name at this
            wallet, and sets it as the primary name.
          </p>
          {waitDone ? (
            <p className="fine">The wait is over — you can finish now.</p>
          ) : (
            <Progress startedAt={pending.startedAt} ms={pending.ms} label="Waiting for ENS" exact />
          )}
          <KV
            rows={[
              ["Name", `${pending.label}.eth`],
              ["Duration", "1 year"],
              ["Cost", `${formatUnits(pendingTotal, 6)} USDC`],
              ["Resolver", pending.resolver],
            ]}
          />
          {short && (
            <p className="err">
              You need {formatUnits(pendingTotal - have, 6)} USDC more to finish.
            </p>
          )}
          <Go onClick={finish} busy={busy} disabled={!waitDone || short || busy} data-test="finish">
            Finish
          </Go>
          <White onClick={reset} data-test="reset">
            Start over
          </White>
        </>
      ) : (
        <>
          <h2>Pick a name</h2>
          <Box
            placeholder="alice"
            value={raw}
            onChange={e => setRaw(e.target.value)}
            disabled={busy}
            data-test="name"
          />
          {bad !== null && raw.trim().length > 0 && <p className="fine">{bad}</p>}
          {shaped && (
            <p className="fine">
              <b>{label}.eth</b> is <b data-test="status">{statusText}</b>
            </p>
          )}
          {shaped && availQ.isError && <p className="fine">Could not check that name on chain.</p>}
          {shaped && avail && (
            <p className="fine">
              One year costs{" "}
              <b data-test="price">
                {price === undefined ? "…" : `${formatUnits(price, 6)} USDC`}
              </b>
            </p>
          )}
          {shaped && avail && price !== undefined && price > have && (
            <p className="err">
              You are {formatUnits(price - have, 6)} USDC short — you will need it to finish.
            </p>
          )}
          <Go onClick={start} busy={busy} disabled={!canStart} data-test="start">
            Start
          </Go>
          <p className="fine">
            Start reserves the name with one signature. After the wait, Finish is one more signature that pays
            in USDC.
          </p>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

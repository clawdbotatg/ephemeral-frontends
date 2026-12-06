import { useEffect, useState } from "react";
import {
  concat,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  numberToHex,
  parseAbi,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
} from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Only, Progress, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 decimals

const DURATION = 365n * 24n * 60n * 60n; // one year
const STORE = "ens-v2-pending";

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

type Msg = { ok: true; text?: string } | { ok: false; text: string } | null;

/** Everything needed for the second signature, kept across the wait (and a reload). */
type Pending = {
  label: string;
  secret: Hex;
  salt: string; // decimal
  resolver: Address;
  price: string; // decimal USDC units
  t0: number; // when the commit landed
};

function randomHex(bytes: number): Hex {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let out = "";
  for (let i = 0; i < buf.length; i++) out += buf[i].toString(16).padStart(2, "0");
  return `0x${out}` as Hex;
}

/** Labels are validated to [a-z0-9-], so every char is one ASCII byte. */
function asciiHex(s: string): Hex {
  let out = "";
  for (let i = 0; i < s.length; i++) out += s.charCodeAt(i).toString(16).padStart(2, "0");
  return `0x${out}` as Hex;
}

function readPending(): Pending | null {
  try {
    const raw = localStorage.getItem(STORE);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<Pending>;
    if (
      typeof p.label !== "string" ||
      typeof p.secret !== "string" ||
      typeof p.salt !== "string" ||
      typeof p.resolver !== "string"
    )
      return null;
    return {
      label: p.label,
      secret: p.secret,
      salt: p.salt,
      resolver: p.resolver as Address,
      price: typeof p.price === "string" ? p.price : "0",
      t0: typeof p.t0 === "number" ? p.t0 : Date.now(),
    };
  } catch {
    return null;
  }
}

export default function App() {
  return (
    <Gate title="Get a .eth name">
      {({ address, chainId }) =>
        chainId === 1 ? <Main safe={address} /> : <Only app="Get a .eth name" nets={[1]} />
      }
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();

  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [pending, setPending] = useState<Pending | null>(() => readPending());
  const [, setTick] = useState(0);

  const label = name.trim().toLowerCase().replace(/\.eth$/, "");
  const nameOk = label.length >= 3 && /^[a-z0-9-]+$/.test(label);

  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const age = useReadContract({ address: REGISTRAR, abi: registrarAbi, functionName: "MIN_COMMITMENT_AGE" });
  const avail = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [label],
    query: { enabled: nameOk, retry: false },
  });
  const priceQ = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [label, DURATION, USDC],
    query: { enabled: nameOk && avail.data === true, retry: false },
  });
  const primaryQ = useReadContract({
    address: UNIVERSAL,
    abi: universalAbi,
    functionName: "reverse",
    args: [safe, 60n],
    query: { retry: false },
  });

  const have = usdc.data ?? 0n;
  const priceTotal = priceQ.data ? priceQ.data[0] + priceQ.data[1] : 0n;
  const pendingPrice = pending ? BigInt(pending.price) : 0n;
  const priceShown = priceTotal > 0n ? priceTotal : pendingPrice;

  const waitMs = Number(age.data ?? 60) * 1000 + 3000;
  const elapsed = pending ? Date.now() - pending.t0 : 0;
  const ready = !!pending && elapsed >= waitMs;
  const secsLeft = pending ? Math.max(0, Math.ceil((waitMs - elapsed) / 1000)) : 0;

  // keep the countdown / the Finish button alive
  useEffect(() => {
    if (!pending) return;
    const id = setInterval(() => setTick(t => (t + 1) % 1_000_000), 500);
    return () => clearInterval(id);
  }, [pending]);

  useEffect(() => {
    if (pending) localStorage.setItem(STORE, JSON.stringify(pending));
    else localStorage.removeItem(STORE);
  }, [pending]);

  const primaryName = primaryQ.error || !primaryQ.data || primaryQ.data[0] === "" ? "" : primaryQ.data[0];

  const statusText = !nameOk
    ? name === ""
      ? "Enter a name."
      : "3 characters or more."
    : avail.isPending
      ? "checking…"
      : avail.data === true
        ? "available"
        : avail.data === false
          ? "taken"
          : "couldn't check.";

  let startProblem: string | null = null;
  if (pending) startProblem = "Name already committed — finish it first.";
  else if (!nameOk) startProblem = null;
  else if (avail.isPending) startProblem = "Checking that name…";
  else if (avail.data !== true) startProblem = "That name is taken.";
  else if (priceTotal <= 0n) startProblem = "No price for that name yet.";
  else if (have < priceTotal) startProblem = "Not enough USDC.";

  let finishProblem: string | null = null;
  if (!pending) finishProblem = "Start first.";
  else if (!ready) finishProblem = `Wait ${secsLeft}s.`;
  else if (pendingPrice <= 0n) finishProblem = "No price.";
  else if (have < pendingPrice) finishProblem = "Not enough USDC.";

  const hint = !pending
    ? nameOk && avail.data === false
      ? "That name is taken — try another."
      : nameOk && priceTotal > 0n && have < priceTotal
        ? "Not enough USDC."
        : null
    : ready && pendingPrice > 0n && have < pendingPrice
      ? "Not enough USDC to pay."
      : null;

  function refresh() {
    return Promise.all([usdc.refetch(), age.refetch(), avail.refetch(), priceQ.refetch(), primaryQ.refetch()]);
  }

  async function start() {
    if (startProblem || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const secret = randomHex(32);
      const salt = BigInt(randomHex(8));
      const resolver = await client.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [safe, salt],
      });
      const commitment = await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [label, safe, secret, zeroAddress, resolver, DURATION, zeroHash],
      });
      await send([
        {
          to: REGISTRAR,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "commit",
            args: [commitment],
          }),
        },
      ]);
      const next: Pending = {
        label,
        secret,
        salt: salt.toString(),
        resolver,
        price: priceTotal.toString(),
        t0: Date.now(),
      };
      setPending(next);
      localStorage.setItem(STORE, JSON.stringify(next));
      setMsg({ ok: true, text: `Reserved ${label}.eth. Come back in ${Math.ceil(waitMs / 1000)}s.` });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (finishProblem || busy || !pending) return;
    setBusy(true);
    setMsg(null);
    try {
      const p = pending;
      const price = BigInt(p.price);
      const salt = BigInt(p.salt);
      const labelHex = asciiHex(p.label);
      const dnsName = concat([
        numberToHex((labelHex.length - 2) / 2, { size: 1 }),
        labelHex,
        "0x03",
        asciiHex("eth"),
        "0x00",
      ] as const);
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [
          [{ account: safe, roleBitmap: BigInt("0x" + "1".repeat(64)) }],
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
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [REGISTRAR, price],
          }),
        },
        {
          to: FACTORY,
          data: encodeFunctionData({
            abi: factoryAbi,
            functionName: "deployProxy",
            args: [RESOLVER_IMPL, salt, init],
          }),
        },
        {
          to: REGISTRAR,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "register",
            args: [p.label, safe, p.secret, zeroAddress, p.resolver, DURATION, USDC, zeroHash],
          }),
        },
        {
          to: REVERSE,
          data: encodeFunctionData({
            abi: reverseAbi,
            functionName: "setName",
            args: [`${p.label}.eth`],
          }),
        },
      ];
      await send(calls); // one signature for all four
      setPending(null);
      localStorage.removeItem(STORE);
      setMsg({
        ok: true,
        text: `You own ${p.label}.eth — registered for a year and set as your primary name.`,
      });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <div className="stack">
        <p className="fine">
          You have <b data-test="usdc">{formatUnits(have, 6)} USDC</b>
        </p>
        <p className="fine">
          Primary name{" "}
          <b data-test="primary">{primaryQ.isPending ? "…" : primaryName === "" ? "none" : primaryName}</b>
        </p>
      </div>

      <Box
        placeholder="alice"
        value={name}
        onChange={e => setName(e.target.value)}
        disabled={!!pending}
        data-test="name"
      />

      <div className="stack">
        <p className="fine">
          <b data-test="status">{statusText}</b>
        </p>
        <p className="fine">
          One year costs{" "}
          <b data-test="price">{priceShown > 0n ? `${formatUnits(priceShown, 6)} USDC` : "—"}</b>
        </p>
      </div>

      {pending && (
        <KV
          rows={[
            ["Name", `${pending.label}.eth`],
            ["Cost", `${formatUnits(pendingPrice, 6)} USDC`],
            ["Resolver", pending.resolver],
          ]}
        />
      )}

      {pending && !ready && <Progress startedAt={pending.t0} ms={waitMs} exact label="ENS waits for the commitment" />}
      {pending && ready && <p className="fine">ENS is ready — finish to register {pending.label}.eth.</p>}
      {hint && <p className="fine">{hint}</p>}

      <Go onClick={start} busy={busy} disabled={!!startProblem || busy} data-test="start">
        Start
      </Go>
      <Go onClick={finish} busy={busy} disabled={!!finishProblem || busy} data-test="finish">
        Finish
      </Go>
      {pending && (
        <White
          onClick={() => {
            setPending(null);
            localStorage.removeItem(STORE);
            setMsg(null);
          }}
          data-test="reset"
        >
          Start over
        </White>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

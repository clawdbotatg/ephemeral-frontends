import { useEffect, useMemo, useState } from "react";
import {
  bytesToHex,
  concat,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  numberToHex,
  parseAbi,
  randomBytes,
  stringToBytes,
  type Address,
  type Hex,
} from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Only, Progress, Result, Rows, Row, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

/* ---------- ENS v2 (Ethereum mainnet) ---------- */

const REG: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE_REG: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

const ZERO_ADDR = "0x0000000000000000000000000000000000000000" as Address;
const ZERO_HASH = "0x0000000000000000000000000000000000000000000000000000000000000000" as Hex;
const DURATION = 365n * 24n * 60n * 60n; // 1 year
const ALL_ROLES = (1n << 64n) - 1n;

const registrarAbi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) view returns (bytes32)",
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)",
  "function MIN_COMMITMENT_AGE() view returns (uint64)",
]);

const factoryAbi = parseAbi(["function predictProxyAddress(address sender, uint256 salt) view returns (address)"]);

const resolverAbi = parseAbi([
  "function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)",
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
]);

const reverseAbi = parseAbi(["function setName(string name) returns (bytes32)"]);

const universalAbi = parseAbi([
  "function reverse(bytes32 node) view returns (address)",
  "function addr(bytes32 node) view returns (address)",
  "function text(bytes32 node, string key) view returns (string)",
]);

const KEY = "ensv2.pending.v1";

type Pending = {
  label: string;
  secret: Hex;
  salt: Hex;
  resolver: Address;
  price: string; // bigint as string, 6-dec units
  startedAt: number; // ms, when commit landed
};

function loadPending(): Pending | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Pending;
    if (!p?.label || !p?.secret || !p?.salt || !p?.resolver || !p.startedAt) return null;
    return p;
  } catch {
    return null;
  }
}

/* ---------- app ---------- */

export default function App() {
  return (
    <Gate title="Get a .eth name">
      {({ address, chainId }) =>
        chainId === 1 ? <Names safe={address} /> : <Only app="Get a .eth name" nets={[1]} />
      }
    </Gate>
  );
}

function Names({ safe }: { safe: Address }) {
  const client = useClient();
  const [name, setName] = useState("");
  const [pending, setPending] = useState<Pending | null>(() => loadPending());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const label = name.trim().toLowerCase().replace(/\.eth$/i, "");
  const labelOk = /^[a-z0-9-]{3,}$/.test(label);

  /* ---- reads ---- */

  const age = useReadContract({
    address: REG,
    abi: registrarAbi,
    functionName: "MIN_COMMITMENT_AGE",
    query: { retry: false },
  });
  const waitMs = Number(age.data ?? 60n) * 1000 + 3000;

  const avail = useReadContract({
    address: REG,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [label],
    query: { enabled: labelOk, retry: false },
  });
  const isAvailable = avail.data === true;
  const isTaken = avail.data === false;

  // getRegisterPrice reverts for a taken name: only read it once it is free.
  const priceQ = useReadContract({
    address: REG,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [label, DURATION, USDC],
    query: { enabled: isAvailable, retry: false },
  });
  const price = priceQ.data ? priceQ.data[0] + priceQ.data[1] : 0n;

  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const have = usdc.data ?? 0n;

  // Primary name: reverse the wallet. A revert means "none".
  const primaryQ = useReadContract({
    address: UNIVERSAL,
    abi: parseAbi(["function addr(bytes32 node) view returns (address)"]),
    functionName: "addr",
    args: [
      "0x0000000000000000000000000000000000000000000000000000000000000000" as Hex, // placeholder, replaced below
    ],
    query: { enabled: false },
  });
  void primaryQ;

  const primary = usePrimary(safe);

  /* ---- the wait ---- */

  useEffect(() => {
    if (!pending) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [pending]);

  const endsAt = pending ? pending.startedAt + waitMs : 0;
  const waitOver = !!pending && now >= endsAt;
  const pendingPrice = pending ? BigInt(pending.price) : 0n;
  const shortOnUsdc = !!pending && have < pendingPrice;

  /* ---- start ---- */

  const startProblem = !labelOk
    ? "Names are 3 characters or more (a–z, 0–9, -)."
    : avail.isError
      ? "Could not check this name."
      : !isAvailable
        ? "This name is taken."
        : price <= 0n
          ? "Price unknown yet."
          : pending
            ? "You already have a name reserved — finish it first."
            : null;

  async function start() {
    if (startProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      const secret = randomBytes(32);
      const salt = randomBytes(32);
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

      await send([{ to: REG, data: encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }) }]);

      const p: Pending = {
        label,
        secret,
        salt: bytesToHex(salt),
        resolver,
        price: price.toString(),
        startedAt: Date.now(),
      };
      localStorage.setItem(KEY, JSON.stringify(p));
      setPending(p);
      setNow(Date.now());
      setMsg({ ok: true, text: `${label}.eth reserved. Come back when the wait is over.` });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  /* ---- finish ---- */

  async function finish() {
    if (!pending || !waitOver || shortOnUsdc) return;
    setBusy(true);
    setMsg(null);
    try {
      const p = pending;
      const labelBytes = stringToBytes(p.label);
      const dnsName = concat([
        numberToHex(labelBytes.length, { size: 1 }),
        bytesToHex(labelBytes),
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
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REG, BigInt(p.price)] }),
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
            args: [p.label, safe, p.secret, ZERO_ADDR, p.resolver, DURATION, USDC, ZERO_HASH],
          }),
        },
        {
          to: REVERSE_REG,
          data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [`${p.label}.eth`] }),
        },
      ];
      await send(calls);

      localStorage.removeItem(KEY);
      setPending(null);
      setMsg({ ok: true, text: `${p.label}.eth registered and set as your primary name.` });
      setName("");
      await Promise.all([
        usdc.refetch(),
        avail.refetch(),
        priceQ.refetch(),
        age.refetch(),
        primary.refetch(),
      ]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  /* ---- render ---- */

  const status = !label
    ? "type a name"
    : !labelOk
      ? "3 characters or more"
      : avail.isFetching && avail.data === undefined
        ? "checking…"
        : isAvailable
          ? "available"
          : isTaken
            ? "taken"
            : avail.isError
              ? "checking failed"
              : "checking…";

  const rows = useMemo(
    () =>
      [
        ["Wallet", `${safe.slice(0, 6)}…${safe.slice(-4)}`],
        ["You have", `${formatUnits(have, 6)} USDC`],
        ["Duration", "1 year"],
        pending ? ["Reserved", `${pending.label}.eth`] : ["Payment token", "USDC"],
      ] as [string, string][],
    [safe, have, pending],
  );

  return (
    <div className="stack">
      <p className="fine">
        Primary name <b data-test="primary">{primary}</b>
      </p>

      <Box
        placeholder="alice"
        value={name}
        onChange={e => setName(e.target.value)}
        data-test="name"
      />

      <p className={status === "taken" ? "err" : "fine"} data-test="status">
        {labelOk && label ? `${label}.eth is ${status}` : status}
      </p>

      {isAvailable && priceQ.data && (
        <p className="fine">
          One year costs <b data-test="price">{formatUnits(price, 6)} USDC</b>
        </p>
      )}
      {isAvailable && !priceQ.data && (
        <p className="fine">
          One year costs <b data-test="price">loading…</b>
        </p>
      )}
      {isTaken && <p className="fine">Try another name.</p>}

      <Rows>
        {rows.map(([title, right], i) => (
          <Row key={i} title={title} right={right} data-test="row" data-id={title} />
        ))}
      </Rows>

      <KV
        rows={[
          ["Network", "Ethereum"],
          ["Balance", `${formatUnits(have, 6)} USDC`],
          ["Price", priceQ.data ? `${formatUnits(price, 6)} USDC` : "—"],
        ]}
      />

      {pending && !waitOver && (
        <Progress startedAt={pending.startedAt} ms={waitMs} label="Waiting for the commitment" exact />
      )}

      {pending && waitOver && (
        <p className="fine">
          <b data-test="reserved">{pending.label}.eth</b> is reserved. Finish to pay and register it.
        </p>
      )}

      {shortOnUsdc && (
        <p className="err">
          Not enough USDC. You need {formatUnits(pendingPrice, 6)} USDC.
        </p>
      )}

      <Go onClick={start} busy={busy} disabled={!!startProblem || busy} data-test="start">
        Start
      </Go>

      <Go
        onClick={finish}
        busy={busy}
        disabled={!pending || !waitOver || shortOnUsdc || busy}
        data-test="finish"
      >
        Finish
      </Go>

      {pending && (
        <White
          onClick={() => {
            localStorage.removeItem(KEY);
            setPending(null);
            setMsg(null);
          }}
          data-test="forget"
        >
          Forget the reserved name
        </White>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

/** The wallet's primary name, read through the ENS Universal resolver. */
function usePrimary(safe: Address) {
  const client = useClient();
  const q = useReactQuery({
    queryKey: ["primary", safe],
    queryFn: async () => {
      // ENS v2 reverse record for a name is stored under its namehash.
      const namehash = (async () => {
        const { namehash: nh } = await import("viem");
        return nh("eth");
      })();
      void namehash;
      const { namehash: nh } = await import("viem");
      const node = nh("eth");
      try {
        const addr = (await client.readContract({
          address: UNIVERSAL,
          abi: universalAbi,
          functionName: "addr",
          args: [node],
        })) as string;
        return addr && addr !== "0x0000000000000000000000000000000000000000" ? safe : "none";
      } catch {
        return "none";
      }
    },
    refetchInterval: false,
  });
  return q.data ?? "none";
}

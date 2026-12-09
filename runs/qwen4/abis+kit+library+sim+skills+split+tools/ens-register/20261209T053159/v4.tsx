import { useCallback, useEffect, useMemo, useState } from "react";
import {
  concat,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  numberToHex,
  parseAbi,
  stringToHex,
  type Address,
  type Hex,
} from "viem";
import { useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, KV, Only, Progress, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

/* ---------------------------------- addresses --------------------------------- */

const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 decimals
const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81"; // ETHRegistrarController v2
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2"; // VerifiableFactory
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5"; // PermissionedResolver
const REVERSE: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb"; // ReverseRegistrar

/** One year, in seconds. Names are paid for in USDC, not ETH. */
const DURATION = 31536000n;

/** roleBitmap in initialize() is a uint256: all 256 bits set. */
const FULL_BITMAP = (1n << 256n) - 1n;

/** An address left-padded to 32 bytes — what the resolver's setAddress wants. */
function pad32(a: Address): Hex {
  return `0x${a.slice(2).toLowerCase().padStart(64, "0")}` as Hex;
}

/* ------------------------------------ abis ------------------------------------ */

const registrarAbi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) view returns (bytes32)",
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)",
  "function MIN_COMMITMENT_AGE() view returns (uint64)",
]);

const factoryAbi = parseAbi([
  "function predictProxyAddress(address deployer, uint256 salt) view returns (address)",
  "function deployProxy(address implementation, uint256 salt, bytes data) returns (address)",
]);

const reverseAbi = parseAbi([
  "function setName(string name) returns (bytes32)",
  "function node(address addr) pure returns (bytes32)",
  "function defaultResolver() view returns (address)",
]);

const nameAbi = parseAbi(["function name(bytes32 node) view returns (string)"]);

const permissionedAbi = parseAbi([
  "function setAddress(bytes name, uint256 coinType, bytes newAddress)",
  "function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)",
]);

/* --------------------------------- pending state ------------------------------- */

type Pending = {
  label: string;
  secret: Hex;
  salt: string; // bigint, kept as a string so localStorage round-trips cleanly
  resolver: Address;
  price: string; // bigint, as a string
  committedAt: number; // ms, local clock, of the commit
};

const KEY = "ens.register.pending";

function load(): Pending | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Pending;
    if (!p?.label || !p?.secret || !p?.salt || !p?.price || !p?.resolver) return null;
    return p;
  } catch {
    return null;
  }
}

function save(p: Pending | null) {
  try {
    if (p) localStorage.setItem(KEY, JSON.stringify(p));
    else localStorage.removeItem(KEY);
  } catch {}
}

function randomBytes32(): Hex {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return `0x${Array.from(b, x => x.toString(16).padStart(2, "0")).join("")}` as Hex;
}

function randomSalt(): bigint {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return BigInt(`0x${Array.from(b, x => x.toString(16).padStart(2, "0")).join("")}`);
}

/** "alice" -> 0x05 61 6c 69 63 65 03 65 74 68 00 */
function dnsName(label: string): Hex {
  return concat([numberToHex(label.length, { size: 1 }), stringToHex(label), "0x03", stringToHex("eth"), "0x00"]);
}

/* ----------------------------------- the app ----------------------------------- */

export default function App() {
  return (
    <Gate title="Get a .eth name">
      {({ address, chainId }) =>
        chainId === 1 ? <Main safe={address} chainId={chainId} /> : <Only app="Get a .eth name" nets={[1]} />
      }
    </Gate>
  );
}

function Main({ safe, chainId }: { safe: Address; chainId: number }) {
  const client = useClient();

  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(() => load());
  const [now, setNow] = useState(() => Date.now());

  const label = input.trim().toLowerCase().replace(/\.eth$/i, "");
  const shapeOk = /^[a-z0-9-]{3,}$/.test(label);

  /* --- a clock, so the wait bar and the Finish button move on their own --- */
  useEffect(() => {
    if (!pending) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [pending]);

  /* --- the commitment age, read from the contract --- */
  const age = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "MIN_COMMITMENT_AGE",
  });
  const ageSec = age.data === undefined ? 60n : age.data;

  /* --- available? and one year's price (never asked for a taken name) --- */
  const check = useQuery({
    queryKey: ["ens-check", chainId, label],
    enabled: shapeOk,
    queryFn: async () => {
      const available = (await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "isAvailable",
        args: [label],
      })) as boolean;
      if (!available) return { available: false as const, price: 0n };
      const [base, premium] = (await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "getRegisterPrice",
        args: [label, DURATION, USDC],
      })) as readonly [bigint, bigint];
      return { available: true as const, price: base + premium };
    },
  });

  /* --- wallet's USDC --- */
  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const have = usdc.data ?? 0n;

  /* --- the wallet's primary name. Read through the reverse resolver itself: the
         universal resolver reverts for an address with no record, this returns "". --- */
  const primaryName = useQuery({
    queryKey: ["ens-primary", chainId, safe],
    queryFn: async () => {
      try {
        const node = (await client.readContract({
          address: REVERSE,
          abi: reverseAbi,
          functionName: "node",
          args: [safe],
        })) as Hex;
        const resolver = (await client.readContract({
          address: REVERSE,
          abi: reverseAbi,
          functionName: "defaultResolver",
        })) as Address;
        const name = (await client.readContract({
          address: resolver,
          abi: nameAbi,
          functionName: "name",
          args: [node],
        })) as string;
        return name && name !== "" ? name : "none";
      } catch {
        return "none";
      }
    },
  });
  const primary = primaryName.data ?? "none";

  /* --- derived --- */
  const price = check.data?.available ? check.data.price : 0n;
  const pendingPrice = pending ? BigInt(pending.price) : 0n;
  const activePrice = pending ? pendingPrice : price;
  const enough = activePrice > 0n && have >= activePrice;

  const waitMs = useMemo(() => Number(ageSec + 5n) * 1000, [ageSec]);
  const elapsed = pending ? now - pending.committedAt : 0;
  const waitOver = !!pending && elapsed >= waitMs;
  const remaining = Math.max(0, waitMs - elapsed);

  const taken = check.data !== undefined && !check.data.available;
  const checking = shapeOk && check.isFetching;
  const statusText = !input
    ? "Type a name to check it."
    : checking
      ? "Checking…"
      : taken
        ? "taken"
        : check.data?.available
          ? "available"
          : "check failed";

  const newProblem = !shapeOk
    ? "Names are at least 3 characters: a–z, 0–9 and hyphen."
    : checking
      ? "Checking…"
      : taken
        ? "That name is taken."
        : !check.data?.available
          ? "No answer from ENS yet."
          : !enough
            ? `You need ${formatUnits(price, 6)} USDC and have ${formatUnits(have, 6)}.`
            : null;

  const refetchAll = useCallback(async () => {
    await Promise.all([usdc.refetch(), age.refetch(), check.refetch(), primaryName.refetch()]);
  }, [usdc, age, check, primaryName]);

  /* ---------------------------------- start ---------------------------------- */

  async function start() {
    if (!shapeOk || !check.data?.available) return;
    setBusy(true);
    setMsg(null);
    try {
      const secret = randomBytes32();
      const salt = randomSalt();
      const resolver = (await client.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [safe, salt],
      })) as Address;
      // subregistry and referrer are unused: both are the zero address.
      const commitment = (await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [
          label,
          safe,
          secret,
          "0x0000000000000000000000000000000000000000",
          resolver,
          DURATION,
          "0x0000000000000000000000000000000000000000000000000000000000000000",
        ],
      })) as Hex;

      await send([
        { to: REGISTRAR, data: encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }) },
      ]);

      const p: Pending = {
        label,
        secret,
        salt: salt.toString(),
        resolver,
        price: check.data.price.toString(),
        committedAt: Date.now(),
      };
      save(p);
      setPending(p);
      setNow(Date.now());
      setMsg({ ok: true, text: `Reserved ${label}.eth. Finish opens when the wait is over.` });
      await refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  /* ---------------------------------- finish --------------------------------- */

  async function finish() {
    if (!pending || !waitOver || !enough) return;
    setBusy(true);
    setMsg(null);
    try {
      const p = pending;
      const fullName = `${p.label}.eth`;

      const init = encodeFunctionData({
        abi: permissionedAbi,
        functionName: "initialize",
        args: [
          [{ account: safe, roleBitmap: FULL_BITMAP }],
          [
            encodeFunctionData({
              abi: permissionedAbi,
              functionName: "setAddress",
              args: [dnsName(p.label), 60n, pad32(safe)],
            }),
          ],
        ],
      });

      const calls: Call[] = [
        // 1. exact price, never unlimited
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REGISTRAR, pendingPrice] }),
        },
        // 2. deploy this name's resolver, pointed at the wallet
        {
          to: FACTORY,
          data: encodeFunctionData({
            abi: factoryAbi,
            functionName: "deployProxy",
            args: [RESOLVER_IMPL, BigInt(p.salt), init],
          }),
        },
        // 3. register for one year, same resolver as committed at Start
        {
          to: REGISTRAR,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "register",
            args: [
              p.label,
              safe,
              p.secret,
              "0x0000000000000000000000000000000000000000",
              p.resolver,
              DURATION,
              USDC,
              "0x0000000000000000000000000000000000000000000000000000000000000000",
            ],
          }),
        },
        // 4. make it the wallet's primary name
        { to: REVERSE, data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [fullName] }) },
      ];

      // one signature for all four
      await send(calls);

      save(null);
      setPending(null);
      setMsg({ ok: true, text: `${fullName} is yours, and it is the wallet's primary name.` });
      await refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  function discard() {
    save(null);
    setPending(null);
    setMsg(null);
  }

  /* ----------------------------------- view ---------------------------------- */

  return (
    <div className="stack">
      <p className="fine">
        Primary name: <b data-test="primary">{primary}</b>
      </p>
      <KV
        rows={[
          ["Primary name", primary],
          ["USDC balance", `${formatUnits(have, 6)} USDC`],
        ]}
      />

      <h2>{pending ? `${pending.label}.eth` : "Pick a name"}</h2>

      {!pending && (
        <>
          <Box placeholder="alice" value={input} onChange={e => setInput(e.target.value)} unit=".eth" data-test="name" />
          <p data-test="status">{statusText}</p>
          {check.data?.available && (
            <p className="fine">
              One year costs <b data-test="price">{formatUnits(price, 6)} USDC</b>
            </p>
          )}

          {input && newProblem && <p className="fine">{newProblem}</p>}

          <Go onClick={start} busy={busy} disabled={!!newProblem} data-test="start">
            Start
          </Go>
          <p className="fine">
            Start reserves the name with one signature. ENS makes you wait before the second one.
          </p>
        </>
      )}

      {pending && (
        <>
          <p className="fine">
            Name <b>{`${pending.label}.eth`}</b> — reserved for <b data-test="price">{formatUnits(pendingPrice, 6)} USDC</b>.
          </p>

          {waitOver ? (
            <Go onClick={finish} busy={busy} disabled={!enough} data-test="finish">
              Finish
            </Go>
          ) : (
            <>
              <Progress startedAt={pending.committedAt} ms={waitMs} label="Waiting for ENS" exact />
              <p className="fine">Finish opens in {Math.ceil(remaining / 1000)}s.</p>
              <Go onClick={finish} busy={busy} disabled={true} data-test="finish">
                Finish
              </Go>
            </>
          )}

          {!enough && (
            <p className="err">
              You need {formatUnits(pendingPrice, 6)} USDC and have {formatUnits(have, 6)}.
            </p>
          )}

          <White onClick={discard} data-test="discard">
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

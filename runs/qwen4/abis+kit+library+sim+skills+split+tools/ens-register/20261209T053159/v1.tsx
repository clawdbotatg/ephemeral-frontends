import { useCallback, useEffect, useMemo, useState } from "react";
import {
  concat,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  numberToHex,
  parseAbi,
  parseUnits,
  stringToHex,
  toHex,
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
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe"; // read primary name

const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
const ZERO_BYTES32: Hex = "0x0000000000000000000000000000000000000000000000000000000000000000";
const FULL_BITMAP: Hex = `0x${"ff".repeat(32)}`;

/** One year, in seconds. Names are sold in USDC, not ETH. */
const DURATION = 31536000n;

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

const reverseAbi = parseAbi(["function setName(string name) returns (bytes32)"]);

const universalAbi = parseAbi([
  "function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)",
]);

const permissionedAbi = parseAbi([
  "function setAddress(bytes name, uint256 coinType, bytes newAddress)",
  "function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)",
]);

/* --------------------------------- pending state ------------------------------- */

type Pending = {
  label: string;
  secret: Hex;
  salt: bigint;
  resolver: Address;
  price: bigint;
  committedAt: number; // ms, local clock, of the commit
};

const KEY = "ens.register.pending";

function load(): Pending | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Pending;
    if (!p?.label || !p?.secret) return null;
    return { ...p, salt: BigInt(p.salt) };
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
  return toHex(b);
}

function randomSalt(): bigint {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return BigInt(toHex(b));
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
        chainId === 1 ? <Main safe={address} /> : <Only app="Get a .eth name" nets={[1]} />
      }
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();

  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(() => load());
  const [now, setNow] = useState(() => Date.now());

  const label = input.trim().toLowerCase().replace(/\.eth$/i, "");
  const shapeOk = /^[a-z0-9-]{3,}$/.test(label);

  /* --- clock, so the wait bar and the Finish button move on their own --- */
  useEffect(() => {
    if (!pending) return;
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
    queryKey: ["ens-check", label, chainId],
    enabled: shapeOk,
    queryFn: async () => {
      const available = await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "isAvailable",
        args: [label],
      });
      if (!available) return { available: false as const, price: 0n };
      const [base, premium] = await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "getRegisterPrice",
        args: [label, DURATION, USDC],
      });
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

  /* --- the wallet's primary name --- */
  const primary = useReadContract({
    address: UNIVERSAL,
    abi: universalAbi,
    functionName: "reverse",
    args: [`0x${safe.slice(2).toLowerCase().padStart(64, "0")}` as Hex, 60n],
  });
  const primaryName = primary.data && typeof primary.data[0] === "string" && primary.data[0] !== "" ? primary.data[0] : "none";

  /* --- derived --- */
  const price = check.data?.available ? check.data.price : 0n;
  const enough = price > 0n && have >= price;

  const waitMs = useMemo(() => {
    if (!pending) return 0;
    return Number(ageSec + 5n) * 1000;
  }, [pending, ageSec]);

  const elapsed = pending ? now - pending.committedAt : 0;
  const waitOver = !!pending && elapsed >= waitMs;
  const remaining = Math.max(0, waitMs - elapsed);

  const taken = check.data && !check.data.available;
  const checking = shapeOk && check.isFetching;

  const statusText = !input ? "Type a name to check it." : checking ? "Checking…" : taken ? "taken" : check.data?.available ? "available" : "check failed";

  const noPendingProblem = !shapeOk
    ? "Names are at least 3 characters: a–z, 0–9, hyphen."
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
    await Promise.all([usdc.refetch(), age.refetch(), check.refetch(), primary.refetch()]);
  }, [usdc, age, check, primary]);

  /* ---------------------------------- start ---------------------------------- */

  async function start() {
    if (!shapeOk || !check.data?.available) return;
    setBusy(true);
    setMsg(null);
    try {
      const secret = randomBytes32();
      const salt = randomSalt();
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
        args: [label, safe, secret, ZERO_ADDRESS, resolver, DURATION, ZERO_BYTES32],
      });
      await send([
        { to: REGISTRAR, data: encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }) },
      ]);
      const p: Pending = {
        label,
        secret,
        salt,
        resolver,
        price: check.data.price,
        committedAt: Date.now(),
      };
      save(p);
      setPending(p);
      setNow(Date.now());
      setMsg({ ok: true, text: `Reserved ${label}.eth. Come back when the wait is over.` });
      await refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  /* ---------------------------------- finish --------------------------------- */

  async function finish() {
    if (!pending || !waitOver) return;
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
              args: [dnsName(p.label), 60n, toHex(safe, { size: 32 })],
            }),
          ],
        ],
      });

      const calls: Call[] = [
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REGISTRAR, p.price] }),
        },
        {
          to: FACTORY,
          data: encodeFunctionData({ abi: factoryAbi, functionName: "deployProxy", args: [RESOLVER_IMPL, p.salt, init] }),
        },
        {
          to: REGISTRAR,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "register",
            args: [p.label, safe, p.secret, ZERO_ADDRESS, p.resolver, DURATION, USDC, ZERO_BYTES32],
          }),
        },
        { to: REVERSE, data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [fullName] }) },
      ];

      await send(calls); // one signature for approve + proxy + register + primary name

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
      <KV
        rows={[
          ["Primary name", primaryName],
          ["USDC balance", `${formatUnits(have, 6)} USDC`],
        ]}
      />
      <p className="fine">
        Primary name: <b data-test="primary">{primaryName}</b>
      </p>

      <h2>{pending ? `${pending.label}.eth` : "Pick a name"}</h2>

      {!pending && (
        <>
          <Box
            placeholder="alice"
            value={input}
            onChange={e => setInput(e.target.value)}
            unit=".eth"
            data-test="name"
          />
          <p data-test="status">{statusText}</p>
          {check.data?.available && (
            <p className="fine">
              One year costs <b data-test="price">{formatUnits(price, 6)} USDC</b>
            </p>
          )}

          {input && noPendingProblem && <p className="fine">{noPendingProblem}</p>}

          <Go onClick={start} busy={busy} disabled={!!noPendingProblem} data-test="start">
            Start
          </Go>
          <p className="fine">
            Start reserves the name with one signature. ENS then makes you wait before the second one.
          </p>
        </>
      )}

      {pending && (
        <>
          <p className="fine">
            Name <b>{`${pending.label}.eth`}</b> — reserved for <b data-test="price">{formatUnits(pending.price, 6)} USDC</b>.
          </p>
          {waitOver ? (
            <Go onClick={finish} busy={busy} disabled={!enough} data-test="finish">
              Finish
            </Go>
          ) : (
            <>
              <Progress startedAt={pending.committedAt} ms={waitMs} label="Waiting for ENS" exact />
              <p className="fine">
                Finish opens in {Math.ceil(remaining / 1000)}s.{" "}
                <Go onClick={finish} busy={busy} disabled={true} data-test="finish">
                  Finish
                </Go>
              </p>
            </>
          )}
          {!enough && <p className="err">You need {formatUnits(pending.price, 6)} USDC to finish.</p>}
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

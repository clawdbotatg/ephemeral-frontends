import { useEffect, useMemo, useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, Net, Only, Progress, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

// Ethereum mainnet — ENS v2 (USDC payment)
const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const ZERO: Address = "0x0000000000000000000000000000000000000000";
const ZERO_HASH: Hex = "0x0000000000000000000000000000000000000000000000000000000000000000";
const YEAR = 31536000n; // 365 days
const FULL_ROLE = BigInt("0x" + "1".repeat(64));
const KEY = "ens-reservation-v1";

const registrarAbi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)",
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)",
  "function MIN_COMMITMENT_AGE() view returns (uint64)",
]);
const factoryAbi = parseAbi([
  "function predictProxyAddress(address deployer, uint256 salt) view returns (address)",
  "function deployProxy(address implementation, uint256 salt, bytes data) returns (address)",
]);
const resolverAbi = parseAbi([
  "function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)",
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
]);
const reverseAbi = parseAbi(["function setName(string name) returns (bytes32)"]);
const universalAbi = parseAbi([
  "function reverse(bytes lookupAddress, uint256 coinType) view returns (string primaryName, address resolver, address reverseResolver)",
]);

function randHex(n: number): Hex {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  let s = "0x";
  for (const b of a) s += b.toString(16).padStart(2, "0");
  return s as Hex;
}

/** DNS wire form: <len><label>03<eth>00 */
function dnsName(label: string): Hex {
  const hex = (s: string) =>
    Array.from(new TextEncoder().encode(s), (b) => b.toString(16).padStart(2, "0")).join("");
  const l = new TextEncoder().encode(label);
  const len = l.length.toString(16).padStart(2, "0");
  return `0x${len}${hex(label)}03${hex("eth")}00` as Hex;
}

type Res = {
  label: string;
  secret: Hex;
  salt: string;
  resolver: Address;
  price: string;
  at: number;
  wait: number;
};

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
  const [phase, setPhase] = useState<"start" | "finish" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [res, setRes] = useState<Res | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // A reservation survives a reload: the second signature needs the secret.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return;
      const r = JSON.parse(raw) as Res;
      if (r && r.label && r.secret && r.salt && r.resolver) {
        setRes(r);
        setMsg({ ok: true, text: `Reserved ${r.label}.eth — finish when the wait is over.` });
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (!res) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [res]);

  const label = useMemo(() => name.trim().toLowerCase().replace(/\.eth$/, ""), [name]);
  const labelOk = /^[a-z0-9-]{3,}$/.test(label);

  const avail = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [label],
    query: { enabled: labelOk },
  });

  // Reverts for a taken name, so only read it once the name is known free.
  const price = useQuery({
    queryKey: ["register-price", label],
    enabled: labelOk && avail.data === true,
    queryFn: async () => {
      const r = await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "getRegisterPrice",
        args: [label, YEAR, USDC],
      });
      const [base, premium] = r as readonly [bigint, bigint];
      return base + premium;
    },
  });

  const minAge = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "MIN_COMMITMENT_AGE",
  });

  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  const primary = useQuery({
    queryKey: ["primary-name", safe],
    queryFn: async () => {
      try {
        const r = await client.readContract({
          address: UNIVERSAL,
          abi: universalAbi,
          functionName: "reverse",
          args: [safe, 60n],
        });
        const n = (Array.isArray(r) ? r[0] : r) as string;
        return n ? n : "none";
      } catch {
        return "none";
      }
    },
  });

  const have = usdc.data ?? 0n;
  const priceBig = price.data;
  const waitMs = res ? res.wait : 0;
  const remain = res ? Math.max(0, res.at + res.wait - now) : 0;
  const waitOver = !!res && remain === 0;
  const busy = phase !== null;

  const refresh = () => {
    void avail.refetch();
    void usdc.refetch();
    void primary.refetch();
    void minAge.refetch();
    void price.refetch();
  };

  let hint: string | null = null;
  if (name.trim() && !labelOk) hint = "Names are 3 or more characters: letters, numbers and hyphens.";
  else if (avail.data === false) hint = "That name is taken.";
  else if (priceBig !== undefined && priceBig > have)
    hint = `Not enough USDC — one year costs ${formatUnits(priceBig, 6)} USDC.`;

  const statusText = !labelOk
    ? "—"
    : avail.data === undefined
      ? "checking…"
      : avail.data
        ? "available"
        : "taken";

  const priceText =
    priceBig !== undefined ? `${formatUnits(priceBig, 6)} USDC` : res ? `${formatUnits(BigInt(res.price), 6)} USDC` : "—";

  const startOff =
    busy || !!res || !labelOk || avail.data !== true || priceBig === undefined || priceBig > have;
  const finishOff = busy || !res || !waitOver || have < BigInt(res?.price ?? "0");

  async function start() {
    if (startOff) return;
    setPhase("start");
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
      const commitment = await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [label, safe, secret, ZERO, resolver, YEAR, ZERO_HASH],
      });
      await send([
        {
          to: REGISTRAR,
          data: encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }),
        },
      ]);
      const age = Number(minAge.data ?? 60n) + 3;
      const rec: Res = {
        label,
        secret,
        salt: salt.toString(),
        resolver,
        price: (priceBig ?? 0n).toString(),
        at: Date.now(),
        wait: age * 1000,
      };
      localStorage.setItem(KEY, JSON.stringify(rec));
      setRes(rec);
      setNow(Date.now());
      setMsg({ ok: true, text: `Reserved ${label}.eth. Wait ${age}s, then finish.` });
      refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setPhase(null);
    }
  }

  async function finish() {
    if (finishOff || !res) return;
    setPhase("finish");
    setMsg(null);
    try {
      const amount = BigInt(res.price);
      const full = `${res.label}.eth`;
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [
          [{ account: safe, roleBitmap: FULL_ROLE }],
          [encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dnsName(res.label), 60n, safe] })],
        ],
      });
      const calls: Call[] = [
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REGISTRAR, amount] }) },
        {
          to: FACTORY,
          data: encodeFunctionData({
            abi: factoryAbi,
            functionName: "deployProxy",
            args: [RESOLVER_IMPL, BigInt(res.salt), init],
          }),
        },
        {
          to: REGISTRAR,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "register",
            args: [res.label, safe, res.secret, ZERO, res.resolver, YEAR, USDC, ZERO_HASH],
          }),
        },
        { to: REVERSE, data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [full] }) },
      ];
      await send(calls);
      localStorage.removeItem(KEY);
      setRes(null);
      setMsg({ ok: true, text: `${full} is yours and is now the wallet's primary name.` });
      refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setPhase(null);
    }
  }

  function forget() {
    localStorage.removeItem(KEY);
    setRes(null);
    setMsg(null);
    refresh();
  }

  return (
    <div className="stack">
      <Net chainId={1} />
      <p className="fine">Register a .eth name on Ethereum. One year, paid in USDC.</p>

      <Box
        placeholder="alice"
        value={name}
        onChange={(e) => setName(e.target.value)}
        unit=".eth"
        data-test="name"
      />

      <p className="fine">
        Status: <b data-test="status">{statusText}</b>
      </p>
      <p className="fine">
        One year costs <b data-test="price">{priceText}</b>
      </p>
      <p className="fine">
        You have <b data-test="balance">{formatUnits(have, 6)} USDC</b>
      </p>
      <p className="fine">
        Primary name: <b data-test="primary">{primary.data ?? "none"}</b>
      </p>

      {hint && <p className="fine">{hint}</p>}

      <Go onClick={start} busy={phase === "start"} disabled={startOff} data-test="start">
        Start
      </Go>

      {res && (
        <>
          <p className="fine">
            Reserved: <b>{res.label}.eth</b>
          </p>
          {!waitOver && <Progress startedAt={res.at} ms={waitMs} label="ENS wait" exact />}
        </>
      )}

      <Go onClick={finish} busy={phase === "finish"} disabled={finishOff} data-test="finish">
        Finish
      </Go>

      {res && <White onClick={forget} data-test="forget">Use a different name</White>}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

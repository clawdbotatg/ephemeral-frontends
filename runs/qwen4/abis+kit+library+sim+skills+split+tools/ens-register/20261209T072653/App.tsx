import { useEffect, useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, type Address, type Hex } from "viem";
import { useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, Only, Progress, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

// --- chain facts (checked on Ethereum mainnet) ---
const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81"; // ENS v2 ETHRegistrar
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2"; // VerifiableFactory
const REVERSE: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb"; // reverse registrar (primary name)
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe"; // universal resolver
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 decimals

const DURATION = 31536000n; // 365 days
const ZERO_ADDR = "0x0000000000000000000000000000000000000000" as Address;
const ZERO32 = "0x0000000000000000000000000000000000000000000000000000000000000000" as Hex;
const MIN_AGE = 60; // seconds, read below
const WAIT_MS = (MIN_AGE + 3) * 1000; // commit must be at least 60s old, plus a margin

const registrarAbi = [
  {
    type: "function",
    name: "isAvailable",
    stateMutability: "view",
    inputs: [{ name: "label", type: "string" }],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "getRegisterPrice",
    stateMutability: "view",
    inputs: [
      { name: "label", type: "string" },
      { name: "duration", type: "uint64" },
      { name: "paymentToken", type: "address" },
    ],
    outputs: [
      { name: "base", type: "uint256" },
      { name: "premium", type: "uint256" },
    ],
  },
  {
    type: "function",
    name: "MIN_COMMITMENT_AGE",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint64" }],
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
  {
    type: "function",
    name: "commit",
    stateMutability: "nonpayable",
    inputs: [{ name: "commitment", type: "bytes32" }],
    outputs: [],
  },
  {
    type: "function",
    name: "register",
    stateMutability: "payable",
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
    inputs: [
      { name: "deployer", type: "address" },
      { name: "salt", type: "uint256" },
    ],
    outputs: [{ type: "address" }],
  },
] as const;

const reverseAbi = [
  {
    type: "function",
    name: "setName",
    stateMutability: "nonpayable",
    inputs: [{ name: "name", type: "string" }],
    outputs: [{ type: "bytes32" }],
  },
] as const;

const universalAbi = [
  {
    // the resolver exposes reverse(bytes,uint256); the address overload reverts
    type: "function",
    name: "reverse",
    stateMutability: "view",
    inputs: [
      { name: "lookupAddress", type: "bytes" },
      { name: "coinType", type: "uint256" },
    ],
    outputs: [
      { name: "primary", type: "string" },
      { name: "resolver", type: "address" },
      { name: "reverseResolver", type: "address" },
    ],
  },
] as const;

type Job = { label: string; secret: Hex; salt: string; resolver: Address; t0: number };

const KEY = "ens.v2.job";
function loadJob(): Job | null {
  try {
    const s = localStorage.getItem(KEY);
    return s ? (JSON.parse(s) as Job) : null;
  } catch {
    return null;
  }
}
function saveJob(j: Job | null) {
  try {
    if (j) localStorage.setItem(KEY, JSON.stringify(j));
    else localStorage.removeItem(KEY);
  } catch {}
}
function randHex(n: number): string {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return "0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
const clean = (s: string) => s.trim().toLowerCase().replace(/\.eth$/, "");

export default function App() {
  return (
    <Gate title="Get a .eth name">
      {({ address, chainId }) => (chainId === 1 ? <Names safe={address} /> : <Only app="Get a .eth name" nets={[1]} />)}
    </Gate>
  );
}

function Names({ safe }: { safe: Address }) {
  const client = useClient();
  const [label, setLabel] = useState("");
  const [job, setJob] = useState<Job | null>(() => loadJob());
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const name = clean(label);
  const okLabel = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name) && name.length >= 3;

  useEffect(() => {
    if (!job) return;
    setNow(Date.now());
    const i = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(i);
  }, [job]);

  const minAge = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "MIN_COMMITMENT_AGE",
  });
  const waitMs = minAge.data !== undefined ? (Number(minAge.data) + 3) * 1000 : WAIT_MS;

  const avail = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [name],
    query: { enabled: okLabel },
  });

  const priceQ = useQuery({
    queryKey: ["ens-price", safe, name, avail.data],
    queryFn: async () => {
      const [base, premium] = await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "getRegisterPrice",
        args: [name, DURATION, USDC],
      });
      return base + premium;
    },
    enabled: okLabel && avail.data === true,
  });

  const bal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  const primary = useQuery({
    queryKey: ["ens-primary", safe],
    queryFn: async () => {
      try {
        // wallet address as 20 bytes; returns "" when the wallet has no primary name
        const r = await client.readContract({
          address: UNIVERSAL,
          abi: universalAbi,
          functionName: "reverse",
          args: [safe, 60n],
        });
        return r[0] || "";
      } catch {
        return "";
      }
    },
  });

  const price = priceQ.data;
  const have = bal.data ?? 0n;
  const readyAt = job ? job.t0 + waitMs : 0;
  const ready = !!job && now >= readyAt;
  const notEnough = price !== undefined && have < price;

  const startProblem = !okLabel
    ? "Enter a name of at least 3 characters (a–z, 0–9, -)."
    : avail.data === false
      ? `${name}.eth is taken.`
      : avail.data === undefined
        ? "Checking…"
        : price === undefined
          ? "No price for this name."
          : null;

  const finishProblem = !job
    ? null
    : !ready
      ? "Wait until the commitment is old enough."
      : price === undefined
        ? "No price for this name."
        : notEnough
          ? "Not enough USDC."
          : null;

  async function start() {
    setBusy(true);
    setMsg(null);
    try {
      const secret = randHex(32) as Hex;
      const salt = BigInt(randHex(32));
      const resolver = (await client.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [safe, salt],
      })) as Address;
      const commitment = (await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [name, safe, secret, ZERO_ADDR, resolver, DURATION, ZERO32],
      })) as Hex;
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
      const j: Job = { label: name, secret, salt: salt.toString(), resolver, t0: Date.now() };
      setJob(j);
      saveJob(j);
      setMsg({ ok: true, text: `Reserved ${name}.eth. Finish it in about a minute.` });
      await Promise.all([bal.refetch(), primary.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (!job) return;
    const p = price;
    if (p === undefined) return;
    setBusy(true);
    setMsg(null);
    const full = `${job.label}.eth`;
    try {
      const calls: Call[] = [
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [REGISTRAR, p],
          }),
        },
        {
          to: REGISTRAR,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "register",
            args: [job.label, safe, job.secret, ZERO_ADDR, job.resolver, DURATION, USDC, ZERO32],
          }),
        },
        {
          to: REVERSE,
          data: encodeFunctionData({
            abi: reverseAbi,
            functionName: "setName",
            args: [full],
          }),
        },
      ];
      await send(calls);
      setJob(null);
      saveJob(null);
      setLabel("");
      setMsg({ ok: true, text: `Registered ${full} for one year and set it as your primary name.` });
      await Promise.all([bal.refetch(), primary.refetch(), avail.refetch(), priceQ.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setJob(null);
    saveJob(null);
    setLabel("");
    setMsg(null);
  }

  const status = okLabel
    ? avail.data === true
      ? "available"
      : avail.data === false
        ? "taken"
        : ""
    : "";

  return (
    <div className="stack">
      <p className="fine">
        Primary name <b data-test="primary">{primary.data ? primary.data : "none"}</b>
      </p>

      <Box
        placeholder="alice"
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        data-test="name"
      />

      <p className="fine" data-test="status">
        {status}
      </p>

      {status === "available" && (
        <p className="fine">
          One year costs <b data-test="price">{price !== undefined ? `${formatUnits(price, 6)} USDC` : "—"}</b>
        </p>
      )}

      <p className="fine">
        You have <b data-test="balance">{formatUnits(have, 6)} USDC</b>
      </p>

      {!job && (
        <Go
          onClick={start}
          busy={busy}
          disabled={!!startProblem}
          data-test="start"
        >
          Start
        </Go>
      )}

      {job && (
        <>
          <p className="fine">
            Reserved <b>{job.label}.eth</b>. ENS waits for the commitment before it lets you register.
          </p>
          {!ready && <Progress startedAt={job.t0} ms={waitMs} label="Waiting for ENS" exact />}
          <Go
            onClick={finish}
            busy={busy}
            disabled={!!finishProblem}
            data-test="finish"
          >
            Finish
          </Go>
          {finishProblem && ready && <p className="err">{finishProblem}</p>}
          <White onClick={reset} data-test="reset">
            Start over
          </White>
        </>
      )}

      {(startProblem && (label || !job)) && !job && <p className="fine">{startProblem}</p>}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

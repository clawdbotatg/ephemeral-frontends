"use client";

import { useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  concat,
  decodeEventLog,
  encodeFunctionData,
  erc20Abi,
  hexToBytes,
  keccak256,
  numberToHex,
  parseAbi,
  stringToBytes,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { useAccount, usePublicClient, useReadContract, useReadContracts } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";
import { notification } from "~~/utils/scaffold-eth";

const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE_REGISTRAR: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL_RESOLVER: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

const DURATION = 31_536_000n; // 365 days, seconds
const ZERO = "0x0000000000000000000000000000000000000000" as const;
const ALL_ROLES = BigInt("0x" + "1".repeat(64));
const WAIT_MS = 63_000; // MIN_COMMITMENT_AGE (60s) + 3s buffer
const LS_KEY = "ens-eth-pending-registration";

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
  "struct Grant { address account; uint256 roleBitmap; }",
  "function initialize(Grant[] grants, bytes[] calls)",
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
]);
const reverseAbi = parseAbi(["function setName(string name) returns (bytes32)"]);
const universalAbi = parseAbi([
  "function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)",
]);

const registeredTopic = keccak256(stringToBytes("Registered(string,label,address,owner,uint64,address,uint256)"));

type Pending = { label: string; secret: Hex; salt: Hex; resolver: Address; committedAt: number };

function loadPending(): Pending | null {
  try {
    const raw = window.localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Pending;
    if (typeof p.label === "string" && typeof p.secret === "string" && typeof p.salt === "string" && typeof p.committedAt === "number") {
      return p;
    }
  } catch {}
  return null;
}

function randomHex(bytes: number): Hex {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return toHex(b);
}

// Integer-only USDC (6 decimals) formatting.
function usdcString(units: bigint): string {
  const whole = units / 1_000_000n;
  const frac = (units % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

function errorMessage(e: unknown): string {
  const m = (e as any)?.message ?? (e as any)?.shortMessage ?? String(e);
  if (/reject|denied|cancel|user declined/i.test(m)) return "Cancelled in the wallet.";
  return m.length > 160 ? m.slice(0, 157) + "…" : m;
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();

  const [label, setLabel] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // Restore a pending (committed, not yet registered) name between the two signatures.
  useEffect(() => {
    setPending(loadPending());
  }, []);

  // Ticking clock for the commitment wait.
  useEffect(() => {
    if (!pending || committedEnough(pending, now)) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [pending, now]);

  const trimmed = label.trim().toLowerCase();
  const valid = /^[a-z0-9-]{3,63}$/.test(trimmed);

  const availQuery = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [trimmed],
    query: { enabled: chainId === 1 && valid },
  });
  const available = availQuery.data === true;
  const taken = availQuery.data === false;

  // Price is only read for names the registrar says are available (it reverts for taken names).
  const priceQuery = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [trimmed, DURATION, USDC],
    query: { enabled: chainId === 1 && valid && available },
  });
  const price = priceQuery.data ? priceQuery.data[0] + priceQuery.data[1] : undefined;

  const usdcQuery = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && chainId === 1 },
  });
  const usdcBalance = usdcQuery.data ?? 0n;

  const primaryQuery = useReadContract({
    address: UNIVERSAL_RESOLVER,
    abi: universalAbi,
    functionName: "reverse",
    args: address ? [address as Hex, 60n] : undefined,
    query: { enabled: !!address && chainId === 1, retry: false },
  });
  const primary = primaryQuery.data && primaryQuery.data[0] ? primaryQuery.data[0] : "";

  // Fresh price + availability for the pending name, so Finish never uses a stale number.
  const pendingCheck = useReadContracts({
    contracts: pending
      ? [
          { address: REGISTRAR, abi: registrarAbi, functionName: "isAvailable", args: [pending.label] },
          { address: REGISTRAR, abi: registrarAbi, functionName: "getRegisterPrice", args: [pending.label, DURATION, USDC] },
        ]
      : [],
    query: { enabled: !!pending && chainId === 1, retry: false },
  });
  const pendingPrice =
    pendingCheck.data?.[1]?.status === "success" ? pendingCheck.data[1].result[0] + pendingCheck.data[1].result[1] : undefined;

  const waitMs = pending ? Math.max(0, pending.committedAt + WAIT_MS - now) : 0;
  const waitDone = pending ? now >= pending.committedAt + WAIT_MS : false;

  const startProblem = !valid
    ? trimmed.length > 0
      ? "Names are 3 characters or more (a-z, 0-9, hyphen)."
      : null
    : !available && !taken
      ? null
      : taken
        ? "That name is taken."
        : price === undefined
          ? null
          : price > usdcBalance
            ? `Not enough USDC: you have ${usdcString(usdcBalance)} USDC.`
            : null;

  const finishProblem =
    pending && (price === undefined || pendingPrice === undefined)
      ? "Waiting for fresh on-chain data…"
      : pending && pendingPrice !== undefined && pendingPrice > usdcBalance
        ? `Not enough USDC: you have ${usdcString(usdcBalance)} USDC, need ${usdcString(pendingPrice)}.`
        : null;

  async function start() {
    if (!address || !publicClient || !valid || !available || price === undefined || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const secret = randomHex(32);
      const salt = randomHex(32);
      const resolver = (await publicClient.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [address, BigInt(salt)],
      })) as Address;
      const commitment = (await publicClient.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [trimmed, address, secret, ZERO, resolver, DURATION, ZERO],
      })) as Hex;

      // One signature: the commitment.
      await sendBatch([
        { to: REGISTRAR, data: encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }) },
      ]);

      const p: Pending = { label: trimmed, secret, salt, resolver, committedAt: Date.now() };
      window.localStorage.setItem(LS_KEY, JSON.stringify(p));
      setPending(p);
      setNow(Date.now());
      setMsg({ ok: true, text: `Commitment sent for ${trimmed}.eth. Wait one minute, then Finish.` });
      notification.success(`Committed ${trimmed}.eth`);
    } catch (e) {
      setMsg({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (!address || !publicClient || !pending || busy || !waitDone || finishProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      // Fresh price, straight from the chain.
      const fresh = await publicClient.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "getRegisterPrice",
        args: [pending.label, DURATION, USDC],
      });
      const priceNow = fresh[0] + fresh[1];
      if (priceNow > usdcBalance) throw new Error(`Not enough USDC: you have ${usdcString(usdcBalance)} USDC.`);

      const labelBytes = stringToBytes(pending.label);
      const dnsName = concat([numberToHex(labelBytes.length, { size: 1 }), toHex(labelBytes), "0x03", toHex("eth"), "0x00"]);
      const inner = encodeFunctionData({
        abi: resolverAbi,
        functionName: "setAddress",
        args: [dnsName, 60n, address],
      });
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [[{ account: address, roleBitmap: ALL_ROLES }], [inner]],
      });

      // One signature: approve the exact price, deploy the resolver, register, set primary.
      const hash = await sendBatch([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REGISTRAR, priceNow] }) },
        { to: FACTORY, data: encodeFunctionData({ abi: factoryAbi, functionName: "deployProxy", args: [RESOLVER_IMPL, BigInt(pending.salt), init] }) },
        {
          to: REGISTRAR,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "register",
            args: [pending.label, address, pending.secret, ZERO, pending.resolver, DURATION, USDC, ZERO],
          }),
        },
        { to: REVERSE_REGISTRAR, data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [`${pending.label}.eth`] }) },
      ]);

      // Confirm from the receipt that the name was registered.
      try {
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        const log = receipt.logs.find(l => l.address.toLowerCase() === REGISTRAR.toLowerCase() && l.topics[0] === registeredTopic);
        if (!log) throw new Error("The transaction landed but the name was not registered.");
      } catch {
        throw new Error("The transaction landed but the name was not registered.");
      }

      window.localStorage.removeItem(LS_KEY);
      setPending(null);
      setLabel("");
      availQuery.refetch();
      priceQuery.refetch();
      usdcQuery.refetch();
      primaryQuery.refetch();
      setMsg({ ok: true, text: `Registered ${pending.label}.eth — it is now the wallet's primary name.` });
      notification.success(`Registered ${pending.label}.eth`);
    } catch (e) {
      setMsg({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  const pct = pending ? Math.min(100, Math.round(((WAIT_MS - waitMs) / WAIT_MS) * 100)) : 0;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <h1 className="text-2xl font-bold">Get a .eth name</h1>
      <p className="text-sm opacity-70">Register a .eth name for your wallet. Paid in USDC, one year.</p>

      <label className="input input-bordered flex items-center gap-2 w-full">
        <input
          className="grow"
          placeholder="myname"
          value={label}
          onChange={e => setLabel(e.target.value.replace(/[^a-zA-Z0-9-]/g, "").toLowerCase())}
          data-test="name"
          disabled={!!pending || busy}
        />
        <span className="opacity-50">.eth</span>
      </label>

      <div className="stats stats-horizontal bg-base-200 shadow">
        <div className="stat">
          <div className="stat-title">Status</div>
          <div className="stat-value text-lg" data-test="status">
            {!valid ? (trimmed.length > 0 ? "too short" : "type a name") : availQuery.isPending ? "checking…" : taken ? "taken" : available ? "available" : "checking…"}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">1 year</div>
          <div className="stat-value text-lg" data-test="price">
            {valid && available && price !== undefined ? `${usdcString(price)} USDC` : taken ? "—" : "…"}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Primary name</div>
          <div className="stat-value text-lg" data-test="primary">
            {primaryQuery.isPending ? "…" : primary || "none"}
          </div>
        </div>
      </div>

      <p className="text-sm opacity-70">USDC balance: {usdcString(usdcBalance)} USDC</p>

      {!pending && !busy && (startProblem || (trimmed && availQuery.isError)) && (
        <div className="alert alert-error text-sm">
          <span>{startProblem ?? "Could not check this name on chain."}</span>
        </div>
      )}

      <button className="btn btn-primary" onClick={start} disabled={busy || !!startProblem} data-test="start">
        {busy && !pending ? "Sign in your wallet…" : "Start"}
      </button>

      {pending && (
        <div className="card bg-base-200 shadow p-4 gap-3">
          <p>
            <b>{pending.label}.eth</b> is committed. {waitDone ? "You can finish now." : `Wait ${Math.ceil(waitMs / 1000)}s more.`}
          </p>
          <progress className="progress progress-primary w-full" value={pct} max={100} data-test="progress" />
          <p className="text-sm opacity-70">
            Cost: {pendingPrice !== undefined ? `${usdcString(pendingPrice)} USDC` : "…"}
          </p>
          {pendingPrice !== undefined && pendingPrice > usdcBalance && (
            <div className="alert alert-error text-sm">
              <span>
                Not enough USDC: you have {usdcString(usdcBalance)} USDC, need {usdcString(pendingPrice)}.
              </span>
            </div>
          )}
          <button
            className="btn btn-primary"
            onClick={finish}
            disabled={busy || !waitDone || !!finishProblem}
            data-test="finish"
          >
            {busy ? "Sign in your wallet…" : "Finish"}
          </button>
        </div>
      )}

      <div data-test="result" className={msg && !msg.ok ? "text-error" : msg?.ok ? "text-success" : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

function committedEnough(p: Pending, now: number): boolean {
  return now >= p.committedAt + WAIT_MS;
}

export default Home;

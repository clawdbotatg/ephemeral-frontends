"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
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
  type Hex,
} from "viem";
import { useAccount, useBalance, usePublicClient, useReadContract, useReadContracts, useWriteContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE_REGISTRAR: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL_RESOLVER: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";

const YEAR = 365n * 24n * 60n * 60n;
const ZERO_ADDR: Address = "0x0000000000000000000000000000000000000000";
const ZERO_HASH: Hex = "0x0000000000000000000000000000000000000000000000000000000000000000";
const ALL_ROLES = BigInt("0x" + "1".repeat(64));

const registrarAbi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) view returns (bytes32)",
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
  salt: string;
  resolver: Address;
  price: string;
  startedAt: number;
};

const STORAGE_KEY = "ens-v2-pending";

function randomBytes(n: number): Hex {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return toHex(a);
}

function dnsName(label: string): Hex {
  const bytes = new TextEncoder().encode(`${label}.eth`);
  const parts: Hex[] = ["0x00"];
  let start = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x2e) {
      parts.push(numberToHex(i - start, { size: 1 }), toHex(bytes.slice(start, i)));
      start = i + 1;
    }
  }
  parts.push("0x00");
  return concat(parts);
}

function errText(e: unknown, fallback: string): string {
  const any = e as any;
  const msg = String(any?.shortMessage ?? any?.message ?? any ?? "");
  if (/reject|denied|cancel|user denied/i.test(msg)) return "Cancelled.";
  return msg || fallback;
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [pending, setPending] = useState<Pending | null>(null);

  const cleanLabel = label.trim().toLowerCase();
  const labelOk = /^[a-z0-9-]{3,}$/.test(cleanLabel);

  const avail = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [cleanLabel],
    query: { enabled: chainId === 1 && labelOk, refetchInterval: 10_000 },
  });

  const isAvail = avail.data === true;
  const isTaken = avail.data === false;

  const price = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [cleanLabel, YEAR, USDC],
    query: { enabled: chainId === 1 && isAvail },
  });

  const basePrice = price.data?.[0];
  const premiumPrice = price.data?.[1];
  const total = basePrice !== undefined && premiumPrice !== undefined ? basePrice + premiumPrice : undefined;

  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && chainId === 1 },
  });

  const eth = useBalance({ address, query: { enabled: !!address && chainId === 1 } });

  const minAge = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "MIN_COMMITMENT_AGE",
    query: { enabled: chainId === 1 },
  });

  const primaryRead = useReadContracts({
    contracts: [
      {
        address: UNIVERSAL_RESOLVER,
        abi: universalAbi,
        functionName: "reverse",
        args: [(address ?? ZERO_ADDR) as Address, 60n],
      },
    ],
    query: { enabled: !!address && chainId === 1 },
  });

  const primary =
    primaryRead.data?.[0]?.status === "success" && Array.isArray(primaryRead.data[0].result)
      ? (primaryRead.data[0].result[0] as string)
      : "";

  const refreshAll = useCallback(async () => {
    await Promise.allSettled([avail.refetch(), price.refetch(), usdc.refetch(), eth.refetch(), minAge.refetch(), primaryRead.refetch()]);
  }, [avail, price, usdc, eth, minAge, primaryRead]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) setPending(JSON.parse(raw) as Pending);
    } catch {}
  }, []);

  useEffect(() => {
    if (!pending) return;
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [pending]);

  const ageSec = minAge.data ?? 60n;
  const ageMs = Number(ageSec) * 1000 + 3000;
  const elapsed = pending ? now - pending.startedAt : 0;
  const waitDone = pending ? elapsed >= ageMs : false;
  const pct = pending ? Math.min(100, Math.floor((elapsed / ageMs) * 100)) : 0;

  const usdcBal = usdc.data ?? 0n;

  const startProblem = useMemo(() => {
    if (chainId !== 1) return "This app works on Ethereum mainnet.";
    if (!labelOk) return "Name must be at least 3 characters (letters, numbers, hyphen).";
    if (isTaken) return "Name is taken.";
    if (!isAvail) return "Could not check availability.";
    if (total === undefined) return "Could not read price.";
    if (usdcBal < total) return `Not enough USDC. Need ${formatUnits(total, 6)} USDC.`;
    if ((eth.data?.value ?? 0n) === 0n) return "No ETH for gas.";
    if (pending) return "A name is already reserved. Finish it first.";
    return null;
  }, [chainId, labelOk, isTaken, isAvail, total, usdcBal, eth.data?.value, pending]);

  async function start() {
    if (!address || !publicClient || startProblem !== null || total === undefined) return;
    setBusy(true);
    setMsg(null);
    try {
      setStage("Making the commitment…");
      const secret = randomBytes(32);
      const saltBig = BigInt("0x" + randomBytes(32));
      const resolver = (await publicClient.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [address, saltBig],
      })) as Address;
      const commitment = (await publicClient.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [cleanLabel, address, secret, ZERO_ADDR, resolver as `0x${string}`, YEAR, ZERO_HASH],
      })) as Hex;

      setStage("Sign the commit in your wallet…");
      await writeContractAsync({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "commit",
        args: [commitment],
      });

      const p: Pending = {
        label: cleanLabel,
        secret,
        salt: saltBig.toString(),
        resolver,
        price: formatUnits(total, 6),
        startedAt: Date.now(),
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
      setPending(p);
      setNow(Date.now());
      setMsg({ ok: true, text: `Reserved ${cleanLabel}.eth. Waiting for the commitment age.` });
      setLabel("");
      await refreshAll();
    } catch (e: unknown) {
      setMsg({ ok: false, text: errText(e, "Start failed.") });
    } finally {
      setBusy(false);
      setStage("");
    }
  }

  async function finish() {
    if (!address || !pending || !waitDone) return;
    setBusy(true);
    setMsg(null);
    try {
      setStage("Sign the registration in your wallet…");
      const priceBig = parseUnits(pending.price, 6);
      const salt = BigInt(pending.salt);
      const secret = pending.secret as Hex;
      const resolver = pending.resolver as `0x${string}`;
      const name = `${pending.label}.eth`;
      const wire = dnsName(pending.label);
      const setAddressCall = encodeFunctionData({
        abi: resolverAbi,
        functionName: "setAddress",
        args: [wire, 60n, address],
      });
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [[{ account: address, roleBitmap: ALL_ROLES }], [setAddressCall]],
      });

      await sendBatch([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REGISTRAR, priceBig] }) },
        {
          to: FACTORY,
          data: encodeFunctionData({ abi: factoryAbi, functionName: "deployProxy", args: [RESOLVER_IMPL, salt, init] }),
        },
        {
          to: REGISTRAR,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "register",
            args: [pending.label, address, secret, ZERO_ADDR, resolver as `0x${string}`, YEAR, USDC, ZERO_HASH],
          }),
        },
        { to: REVERSE_REGISTRAR, data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [name] }) },
      ]);

      window.localStorage.removeItem(STORAGE_KEY);
      setPending(null);
      setMsg({ ok: true, text: `Registered ${name}.` });
      await refreshAll();
    } catch (e: unknown) {
      setMsg({ ok: false, text: errText(e, "Finish failed.") });
    } finally {
      setBusy(false);
      setStage("");
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum mainnet.</p>;

  return (
    <div className="max-w-md mx-auto p-4 flex flex-col gap-4">
      <div>
        <label className="label" htmlFor="name">
          Name
        </label>
        <input
          id="name"
          className="input input-bordered w-full"
          value={label}
          onChange={e => setLabel(e.target.value.replace(/\.eth$/i, ""))}
          placeholder="myname"
          data-test="name"
        />
      </div>

      <div className="stats stats-vertical shadow">
        <div className="stat">
          <div className="stat-title">Status</div>
          <div className="stat-value text-lg" data-test="status">
            {!labelOk ? "—" : avail.isLoading ? "…" : isAvail ? "available" : isTaken ? "taken" : "—"}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">One year</div>
          <div className="stat-value text-lg" data-test="price">
            {total === undefined ? "—" : `${formatUnits(total, 6)} USDC`}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Your USDC</div>
          <div className="stat-value text-lg" data-test="usdc">
            {formatUnits(usdcBal, 6)} USDC
          </div>
        </div>
      </div>

      <button className="btn btn-primary" onClick={start} disabled={busy || startProblem !== null} data-test="start">
        {busy ? stage || "Signing…" : "Start"}
      </button>

      {pending && (
        <div className="flex flex-col gap-2">
          <p>
            Reserved <b>{pending.label}.eth</b>
          </p>
          <progress className="progress progress-primary w-full" value={pct} max={100} />
          <p className="text-sm opacity-70">
            {waitDone ? "Commitment is old enough. You can finish." : `Wait ${Math.max(0, Math.ceil((ageMs - elapsed) / 1000))}s`}
          </p>
        </div>
      )}

      <button
        className="btn btn-secondary"
        onClick={finish}
        disabled={busy || !pending || !waitDone}
        data-test="finish"
      >
        {busy ? stage || "Signing…" : "Finish"}
      </button>

      {startProblem && <p className="text-sm opacity-70">{startProblem}</p>}

      <p>
        Primary name: <b data-test="primary">{primary || "none"}</b>
      </p>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : msg ? "text-success" : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

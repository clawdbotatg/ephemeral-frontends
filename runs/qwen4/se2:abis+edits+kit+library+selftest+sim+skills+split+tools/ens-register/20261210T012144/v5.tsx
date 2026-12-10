"use client";

import { useEffect, useState } from "react";
import type { NextPage } from "next";
import {
  concat,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  hexToBigInt,
  numberToHex,
  parseAbi,
  parseUnits,
  toHex,
  zeroAddress,
  zeroHash,
  type Address,
} from "viem";
import { useAccount, usePublicClient, useReadContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";

const REG: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

const DURATION = 365n * 24n * 60n * 60n; // one year
const ALL_ROLES = BigInt("0x" + "1".repeat(64));
const STORE_KEY = "ens-v2-pending-registration";

function randomHex32(): `0x${string}` {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return `0x${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
}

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
  secret: string;
  salt: string;
  resolver: string;
  price: string;
  startedAt: number;
};

function humanError(e: unknown): string {
  const m = (e as any)?.shortMessage ?? (e as any)?.message ?? String(e);
  if (/reject|denied|cancel|user denied/i.test(m)) return "Cancelled in the wallet.";
  if (/CommitmentTooOld|TooEarly|not old enough/i.test(m)) return "Commitment is too new. Wait for the timer and try again.";
  if (/INSUFFICIENT_BALANCE|balance/i.test(m)) return "Not enough USDC.";
  return m.slice(0, 160) || "It failed.";
}

function Progress({ startedAt, totalMs, now }: { startedAt: number; totalMs: number; now: number }) {
  const elapsed = Math.max(0, now - startedAt);
  const pct = Math.min(100, (elapsed / totalMs) * 100);
  const left = Math.max(0, Math.ceil((startedAt + totalMs - now) / 1000));
  return (
    <div className="flex flex-col gap-1">
      <progress className="progress progress-primary w-full" value={pct} max={100} data-test="progress" />
      <p className="text-sm opacity-70" data-test="wait">
        {left > 0 ? `Waiting ${left}s — ENS must age the commitment before it can be claimed.` : "The commitment has aged. You can finish."}
      </p>
    </div>
  );
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();

  const [raw, setRaw] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [chainNow, setChainNow] = useState<number | null>(null);

  // Follow the chain's clock (tests move it, real time does not).
  useEffect(() => {
    if (!publicClient) return;
    let on = true;
    const tick = async () => {
      try {
        const b = await publicClient.getBlock();
        if (on) setChainNow(Number(b.timestamp) * 1000);
      } catch {}
    };
    tick();
    const t = setInterval(tick, 3000);
    return () => {
      on = false;
      clearInterval(t);
    };
  }, [publicClient]);

  // label: no ".eth", lowercase, 3+ chars
  const label = raw.trim().toLowerCase().replace(/\.eth$/, "");
  const labelValid = /^[a-z0-9-]{3,}$/.test(label);

  useEffect(() => {
    try {
      const s = localStorage.getItem(STORE_KEY);
      if (s) setPending(JSON.parse(s) as Pending);
    } catch {}
    setLoaded(true);
  }, []);

  const available = useReadContract({
    address: REG,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: labelValid ? [label] : undefined,
    query: { enabled: labelValid },
  });

  const priceRead = useReadContract({
    address: REG,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: labelValid ? [label, DURATION, USDC] : undefined,
    query: { enabled: labelValid && available.data === true },
  });

  const minAge = useReadContract({
    address: REG,
    abi: registrarAbi,
    functionName: "MIN_COMMITMENT_AGE",
  });

  const primary = useReadContract({
    address: UNIVERSAL,
    abi: universalAbi,
    functionName: "reverse",
    args: address ? ([address as `0x${string}`, 60n] as const) : undefined,
    query: { enabled: !!address },
  });

  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });

  const allowance = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "allowance",
    args: address ? [address, REG] : undefined,
    query: { enabled: !!address && !!pending },
  });

  function refetchAll() {
    available.refetch();
    priceRead.refetch();
    primary.refetch();
    usdc.refetch();
    allowance.refetch();
  }

  const priceBase = priceRead.data ? priceRead.data[0] : undefined;
  const price = priceBase !== undefined ? priceBase + (priceRead.data?.[1] ?? 0n) : undefined;
  const balance = usdc.data ?? 0n;

  const minAgeMs = Number(minAge.data ?? 60n) * 1000;
  const waitOver = !!pending && (chainNow ?? 0) >= pending.startedAt + minAgeMs;
  const pendingPrice = pending ? parseUnits(pending.price, 6) : 0n;
  const haveAllowance = (allowance.data ?? 0n) >= pendingPrice;

  const startProblem = !labelValid
    ? "A name is 3 or more characters: a–z, 0–9, hyphen."
    : available.data !== true
      ? available.isPending || available.isFetching
        ? "Checking…"
        : available.data === false
          ? `${label}.eth is taken.`
          : "Checking…"
      : price === undefined
        ? "Reading the price…"
        : balance < (price ?? 0n)
          ? "Not enough USDC."
          : pending
            ? "A name is already being registered. Finish it first."
            : null;

  const finishProblem = !pending
    ? "Start first."
    : !waitOver
      ? "Wait for the timer."
      : balance < pendingPrice
        ? "Not enough USDC."
        : null;

  async function start() {
    if (!address || !publicClient || startProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      const secret = randomHex32();
      const salt = hexToBigInt(randomHex32());
      const resolver = (await publicClient.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [address, salt],
      })) as Address;
      const commitment = (await publicClient.readContract({
        address: REG,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [label, address, secret, zeroAddress, resolver, DURATION, zeroHash],
      })) as `0x${string}`;
      await sendBatch([
        { to: REG, data: encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }) },
      ]);
      const blk = await publicClient.getBlock();
      const p: Pending = {
        label,
        secret,
        salt: salt.toString(),
        resolver,
        price: (price ?? 0n).toString(),
        startedAt: Number(blk.timestamp) * 1000 + 3000,
      };
      setPending(p);
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(p));
      } catch {}
      setMsg({ ok: true, text: `Committed ${label}.eth. Wait for the timer, then Finish.` });
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (!address || !pending || finishProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      const labelBytes = toHex(pending.label);
      const dnsName = concat([numberToHex(pending.label.length, { size: 1 }), labelBytes, "0x03" as const, toHex("eth"), "0x00" as const]);
      const setAddr = encodeFunctionData({
        abi: resolverAbi,
        functionName: "setAddress",
        args: [dnsName, 60n, address],
      });
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [[{ account: address, roleBitmap: ALL_ROLES }], [setAddr]],
      });
      await sendBatch([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REG, pendingPrice] }) },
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
            args: [pending.label, address, pending.secret as `0x${string}`, zeroAddress, pending.resolver as Address, DURATION, USDC, zeroHash],
          }),
        },
        { to: REVERSE, data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [`${pending.label}.eth`] }) },
      ]);
      setPending(null);
      try {
        localStorage.removeItem(STORE_KEY);
      } catch {}
      setRaw("");
      setMsg({ ok: true, text: `${pending.label}.eth is yours and is now your primary name.` });
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  const primaryName = (primary.data ? primary.data[0] : "") || "none";

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <h1 className="text-xl font-bold">Get a .eth name</h1>
      <p className="text-sm opacity-70">
        Wallet: <Addressish address={address} /> · Primary name: <b data-test="primary">{primary.isPending ? "…" : primaryName}</b>
      </p>

      <label className="flex flex-col gap-1">
        <span className="text-sm font-medium">Name (without .eth)</span>
        <div className="flex items-center gap-2">
          <input
            className="input input-bordered w-full"
            placeholder="myname"
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
            data-test="name"
          />
          <span className="opacity-60">.eth</span>
        </div>
      </label>

      {labelValid && (
        <p>
          Status:{" "}
          <b data-test="status">
            {available.isPending || available.isFetching ? "checking…" : available.data === true ? "available" : "taken"}
          </b>
        </p>
      )}

      {labelValid && available.data === true && (
        <p>
          One year costs{" "}
          <b data-test="price">{price === undefined ? "…" : `${formatUnits(price, 6)} USDC`}</b>
        </p>
      )}

      <p>
        You have <b data-test="usdc-balance">{formatUnits(balance, 6)} USDC</b>
      </p>

      {startProblem && !pending && label.length > 0 && <p className="text-sm opacity-70">{startProblem}</p>}

      <button className="btn btn-primary" onClick={start} disabled={busy || !!startProblem} data-test="start">
        {busy ? "Sign in your wallet…" : "Start"}
      </button>

      {pending && (
        <div className="card bg-base-200 shadow p-4 flex flex-col gap-3">
          <p className="text-sm">
            <b data-test="pending-name">{pending.label}.eth</b> is committed. Price {formatUnits(pendingPrice, 6)} USDC.
          </p>
          <Progress startedAt={pending.startedAt} totalMs={minAgeMs} now={chainNow ?? pending.startedAt} />
          {!haveAllowance && <p className="text-sm opacity-70">Finishing also approves {formatUnits(pendingPrice, 6)} USDC for the registrar.</p>}
          <button className="btn btn-primary" onClick={finish} disabled={busy || !!finishProblem} data-test="finish">
            {busy ? "Sign in your wallet…" : "Finish"}
          </button>
          {finishProblem && waitOver && <p className="text-sm text-error">{finishProblem}</p>}
        </div>
      )}

      {!loaded && <p className="text-sm opacity-70">Loading…</p>}

      <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
        {msg?.text}
      </div>
    </div>
  );
};

function Addressish({ address }: { address: string }) {
  return <span className="font-mono text-xs">{`${address.slice(0, 6)}…${address.slice(-4)}`}</span>;
}

export default Home;

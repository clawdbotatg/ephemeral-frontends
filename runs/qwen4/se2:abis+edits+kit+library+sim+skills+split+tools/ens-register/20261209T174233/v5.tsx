"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  type Address,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  numberToHex,
  parseAbi,
  toHex,
} from "viem";
import { useAccount, usePublicClient, useReadContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";
import { notification } from "~~/utils/scaffold-eth";

const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE_REGISTRAR: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL_RESOLVER: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
const ZERO_HASH: `0x${string}` = "0x0000000000000000000000000000000000000000000000000000000000000000";
const ONE_YEAR: bigint = 365n * 24n * 60n * 60n;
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

function randomHex32(): `0x${string}` {
  return toHex(globalThis.crypto.getRandomValues(new Uint8Array(32))) as `0x${string}`;
}

type Pending = {
  label: string;
  secret: `0x${string}`;
  salt: `0x${string}`;
  resolver: `0x${string}`;
  committedAt: number;
  price: string;
};

const STORE_KEY = "ens-v2.pending.v1";

function humanError(e: any): string {
  const m: string = e?.shortMessage ?? e?.message ?? String(e ?? "It failed.");
  if (/reject|denied|cancel|user denied/i.test(m)) return "Cancelled in the wallet.";
  if (/CommitmentTooOld/i.test(m)) return "The commitment is too old. Start again.";
  if (/CommitmentNotOldEnough|NotOldEnough/i.test(m)) return "Too early — the wait is not over yet.";
  if (/insufficient|balance/i.test(m)) return "Not enough USDC.";
  return m.replace(/^execution reverted.*/, "The wallet or the contract refused it.").slice(0, 140);
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();

  const [raw, setRaw] = useState("");
  const [busy, setBusy] = useState<"start" | "finish" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const label = raw.trim().toLowerCase();
  const labelOk = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/.test(label) && label.length >= 3;
  const onMainnet = chainId === 1;

  useEffect(() => {
    try {
      const s = localStorage.getItem(STORE_KEY);
      if (s) {
        const p = JSON.parse(s) as Pending;
        if (p?.label && p?.secret && p?.salt && p?.resolver) setPending(p);
      }
    } catch {}
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [pending]);

  const availability = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: labelOk && onMainnet && address ? [label] : undefined,
    query: { enabled: labelOk && onMainnet && !!address },
  });
  const available = availability.data;

  const price = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: available === true && labelOk && onMainnet && address ? [label, ONE_YEAR, USDC] : undefined,
    query: { enabled: available === true && labelOk && onMainnet && !!address },
  });
  const cost = price.data ? price.data[0] + price.data[1] : 0n;

  const minAge = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "MIN_COMMITMENT_AGE",
    query: { enabled: onMainnet && !!address },
  });
  const ageSeconds = minAge.data ?? 60n;

  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: onMainnet && !!address },
  });
  const have = usdc.data ?? 0n;

  const primary = useReadContract({
    address: UNIVERSAL_RESOLVER,
    abi: universalAbi,
    functionName: "reverse",
    args: (address && onMainnet ? [address, 60n] : undefined) as readonly [`0x${string}`, bigint] | undefined,
    query: { enabled: onMainnet && !!address, retry: false },
  });
  const primaryName = primary.data?.[0] ? primary.data[0] : "none";

  const refresh = useCallback(async () => {
    await Promise.all([availability.refetch(), price.refetch(), usdc.refetch(), primary.refetch()]);
  }, [availability, price, usdc, primary]);

  const readyAt = pending ? pending.committedAt + Number(ageSeconds) * 1000 + 5000 : 0;
  const waitLeft = pending ? Math.max(0, Math.ceil((readyAt - now) / 1000)) : 0;
  const waitTotal = Number(ageSeconds) + 5;
  const waitPct = pending
    ? Math.min(100, Math.max(0, Math.round(((now - pending.committedAt) / (waitTotal * 1000)) * 100)))
    : 0;

  const startProblem = !onMainnet
    ? "This app works on Ethereum mainnet."
    : !label
      ? "Enter a name."
      : label.length < 3
        ? "Names are 3 characters or more."
        : !labelOk
          ? "Only letters, numbers and hyphens (not at the ends)."
          : availability.isLoading || availability.isFetching
            ? "Checking…"
            : available === false
              ? "That name is taken."
              : available === undefined
                ? "Checking…"
                : price.data === undefined
                  ? "Reading the price…"
                  : have < cost
                    ? `You need ${formatUnits(cost, 6)} USDC.`
                    : null;

  const finishProblem = !pending
    ? "Start first."
    : waitLeft > 0
      ? `Wait ${waitLeft}s.`
      : have < BigInt(pending.price)
        ? `You need ${formatUnits(BigInt(pending.price), 6)} USDC.`
        : null;

  async function start() {
    if (!address || !publicClient || startProblem) return;
    setBusy("start");
    setMsg(null);
    try {
      const secret = randomHex32();
      const salt = randomHex32();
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
        args: [label, address, secret, ZERO_ADDRESS, resolver, ONE_YEAR, ZERO_HASH],
      })) as `0x${string}`;

      await sendBatch([
        { to: REGISTRAR, data: encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }) },
      ]);

      const p: Pending = {
        label,
        secret,
        salt,
        resolver,
        committedAt: Date.now(),
        price: cost.toString(),
      };
      localStorage.setItem(STORE_KEY, JSON.stringify(p));
      setPending(p);
      setNow(Date.now());
      setMsg({ ok: true, text: `${label}.eth reserved. Come back when the wait is over.` });
      notification.success("Name reserved");
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
      notification.error(humanError(e));
    } finally {
      setBusy(null);
    }
  }

  function dnsName(l: string): `0x${string}` {
    const bytes = new Uint8Array(l.length + 5);
    bytes[0] = l.length;
    for (let i = 0; i < l.length; i++) bytes[i + 1] = l.charCodeAt(i);
    bytes[l.length + 1] = 3; // "eth"
    bytes[l.length + 2] = 0x65;
    bytes[l.length + 3] = 0x74;
    bytes[l.length + 4] = 0x68;
    return toHex(bytes) as `0x${string}`;
  }

  async function finish() {
    if (!address || !pending || finishProblem) return;
    setBusy("finish");
    setMsg(null);
    const priceBig = BigInt(pending.price);
    const full = `${pending.label}.eth`;
    try {
      const nameBytes = dnsName(full);
      const setAddressData = encodeFunctionData({
        abi: resolverAbi,
        functionName: "setAddress",
        args: [nameBytes, 60n, address] as const,
      });
      await sendBatch([
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REGISTRAR, priceBig] }),
        },
        {
          to: FACTORY,
          data: encodeFunctionData({
            abi: factoryAbi,
            functionName: "deployProxy",
            args: [RESOLVER_IMPL, BigInt(pending.salt), "0x"],
          }),
        },
        {
          to: pending.resolver,
          data: encodeFunctionData({
            abi: resolverAbi,
            functionName: "initialize",
            args: [[{ account: address, roleBitmap: ALL_ROLES }], [setAddressData]],
          }),
        },
        {
          to: pending.resolver,
          data: encodeFunctionData({
            abi: resolverAbi,
            functionName: "setAddress",
            args: [nameBytes, 60n, address] as const,
          }),
        },
        {
          to: REGISTRAR,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "register",
            args: [pending.label, address, pending.secret, ZERO_ADDRESS, pending.resolver, ONE_YEAR, USDC, ZERO_HASH],
          }),
        },
        {
          to: REVERSE_REGISTRAR,
          data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [full] }),
        },
      ]);

      localStorage.removeItem(STORE_KEY);
      setPending(null);
      setRaw("");
      setMsg({ ok: true, text: `${full} is yours. It is set as the wallet's primary name.` });
      notification.success(`${full} registered`);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
      notification.error(humanError(e));
    } finally {
      setBusy(null);
    }
  }

  const stats = useMemo(
    () => [
      { k: "ETH balance", v: "" },
      { k: "USDC balance", v: `${formatUnits(have, 6)} USDC` },
    ],
    [have],
  );

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onMainnet) return <p className="p-4">This app works on Ethereum mainnet.</p>;

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-4 p-4">
      <div className="card bg-base-100 shadow">
        <div className="card-body">
          <h2 className="card-title">Get a .eth name</h2>

          <label className="label" htmlFor="name-input">
            <span className="label-text">Name (without .eth)</span>
          </label>
          <input
            id="name-input"
            className="input input-bordered w-full"
            placeholder="myname"
            value={raw}
            onChange={e => setRaw(e.target.value)}
            data-test="name"
          />

          <div className="mt-2">
            {label && (
              <p>
                <b data-test="status">
                  {available === true ? "available" : available === false ? "taken" : "…"}
                </b>
              </p>
            )}
            {available === true && price.data !== undefined && (
              <p>
                One year: <b data-test="price">{formatUnits(cost, 6)} USDC</b>
              </p>
            )}
          </div>

          <div className="mt-2">
            <p className="text-sm opacity-70">
              {stats[1].k}: <span data-test="usdc">{stats[1].v}</span>
            </p>
            <p className="text-sm opacity-70">
              Primary name: <b data-test="primary">{primaryName}</b>
            </p>
          </div>

          <button
            className="btn btn-primary mt-2"
            onClick={start}
            disabled={!!busy || !!startProblem || !!pending}
            data-test="start"
          >
            {busy === "start" ? "Sign in your wallet…" : pending ? "Reserved — finish below" : "Start"}
          </button>
          {label && !pending && startProblem && <p className="text-sm opacity-70">{startProblem}</p>}
          {pending && <p className="text-sm opacity-70">{pending.label}.eth is reserved for this wallet.</p>}
        </div>
      </div>

      {pending && (
        <div className="card bg-base-100 shadow">
          <div className="card-body">
            <h3 className="card-title">Wait for the commitment</h3>
            <progress className="progress progress-primary w-full" value={waitPct} max="100" data-test="progress" />
            <p className="text-sm">
              {waitLeft > 0 ? (
                <>
                  <b data-test="wait">{waitLeft}s</b> left
                </>
              ) : (
                "The wait is over."
              )}
            </p>
            <button
              className="btn btn-primary"
              onClick={finish}
              disabled={!!busy || !!finishProblem}
              data-test="finish"
            >
              {busy === "finish" ? "Sign in your wallet…" : "Finish"}
            </button>
            {finishProblem && waitLeft === 0 && <p className="text-sm opacity-70">{finishProblem}</p>}
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => {
                localStorage.removeItem(STORE_KEY);
                setPending(null);
              }}
              disabled={!!busy}
            >
              Discard
            </button>
          </div>
        </div>
      )}

      <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

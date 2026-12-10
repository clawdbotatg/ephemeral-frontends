"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  concat,
  type Hex,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  numberToHex,
  parseAbi,
  toBytes,
  toHex,
  zeroAddress,
  zeroHash,
} from "viem";
import { useAccount, usePublicClient, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";
import { notification } from "~~/utils/scaffold-eth";
import { sendBatch } from "~~/utils/safeBatch";

const REGISTRAR = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE_REGISTRAR = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

const DURATION = 365n * 24n * 60n * 60n;
const ALL_ROLES = BigInt("0x" + "1".repeat(64));
const STORAGE_KEY = "ens-v2-pending";
const BUFFER_MS = 3000;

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
  secret: Hex;
  salt: Hex;
  resolver: Hex;
  price: string; // decimal string of USDC base units, from a bigint
  startedAt: number;
  readyAt: number;
};

function randomHex(bytes: number): Hex {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return toHex(b);
}

function humanError(e: unknown): string {
  const m = (e as any)?.message ?? (e as any)?.shortMessage ?? String(e ?? "");
  if (/reject|denied|cancel|user rejected/i.test(m)) return "Cancelled in the wallet.";
  if (/insufficient/i.test(m)) return "Not enough funds.";
  const short = (e as any)?.shortMessage;
  return short || m.replace(/^execution reverted(: )?/i, "It failed: ") || "It failed.";
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [name, setName] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<"" | "start" | "finish">("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const p = JSON.parse(raw) as Pending;
        if (p?.label && p?.secret && p?.salt) setPending(p);
      }
    } catch {}
    setLoaded(true);
  }, []);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 400);
    return () => clearInterval(id);
  }, []);

  const label = useMemo(() => {
    const n = name.trim().toLowerCase();
    return n.endsWith(".eth") ? n.slice(0, -4) : n;
  }, [name]);
  const labelOk = label.length >= 3 && /^[a-z0-9-]+$/.test(label);

  const available = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [label],
    query: { enabled: labelOk, refetchOnWindowFocus: false },
  });
  const minAge = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "MIN_COMMITMENT_AGE",
    query: { staleTime: Infinity },
  });

  const price = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [label, DURATION, USDC],
    query: { enabled: labelOk && available.data === true, refetchOnWindowFocus: false },
  });
  const priceTotal = price.data ? (price.data[0] ?? 0n) + (price.data[1] ?? 0n) : 0n;

  const primary = useReadContract({
    address: UNIVERSAL,
    abi: universalAbi,
    functionName: "reverse",
    args: address ? [address as Hex, 60n] : undefined,
    query: { enabled: !!address, refetchOnWindowFocus: false },
  });
  const primaryName = (primary.data?.[0] as string | undefined) || "";

  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address, refetchOnWindowFocus: false },
  });

  const ageSeconds = Number(minAge.data ?? 60n);
  const waitTotal = pending ? Math.max(1, pending.readyAt - pending.startedAt) : 1;
  const elapsed = pending ? Math.min(waitTotal, Math.max(0, now - pending.startedAt)) : 0;
  const waitDone = !!pending && now >= pending.readyAt;
  const remaining = pending ? Math.max(0, Math.ceil((pending.readyAt - now) / 1000)) : 0;

  const refetchAll = useCallback(async () => {
    await Promise.all([available.refetch(), price.refetch(), primary.refetch(), usdc.refetch()]);
  }, [available, price, primary, usdc]);

  function storePending(p: Pending | null) {
    setPending(p);
    try {
      if (p) localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
      else localStorage.removeItem(STORAGE_KEY);
    } catch {}
  }

  async function start() {
    if (!address || !labelOk || busy) return;
    setBusy("start");
    setMsg(null);
    try {
      const secret = randomHex(32);
      const salt = randomHex(32);
      const resolver = (await publicClient!.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [address, BigInt(salt)],
      })) as Hex;
      const commitment = (await publicClient!.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [label, address, secret, zeroAddress, resolver, DURATION, zeroHash],
      })) as Hex;

      const startedAt = Date.now();
      await writeTx(() =>
        writeContractAsync({ address: REGISTRAR, abi: registrarAbi, functionName: "commit", args: [commitment] }),
      );
      const landedAt = Date.now();
      storePending({
        label,
        secret,
        salt,
        resolver,
        price: priceTotal.toString(),
        startedAt: landedAt,
        readyAt: landedAt + BUFFER_MS + ageSeconds * 1000,
      });
      setMsg({ ok: true, text: `Committed "${label}.eth". Wait ${ageSeconds}s, then Finish.` });
      notification.success("Commitment sent");
      await refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
      notification.error(humanError(e));
    } finally {
      setBusy("");
    }
  }

  async function finish() {
    if (!address || !pending || busy || !waitDone) return;
    setBusy("finish");
    setMsg(null);
    try {
      const cost = BigInt(pending.price);
      const have = usdc.data ?? 0n;
      if (cost > have) throw new Error("Not enough USDC for one year.");

      const labelBytes = toBytes(pending.label);
      const dnsName = concat([
        numberToHex(labelBytes.length, { size: 1 }),
        toHex(labelBytes),
        "0x03",
        toHex("eth"),
        "0x00",
      ]);
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [
          [{ account: address as Hex, roleBitmap: ALL_ROLES }],
          [encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dnsName, 60n, address] })],
        ],
      });

      await sendBatch([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REGISTRAR, cost] }) },
        {
          to: FACTORY,
          data: encodeFunctionData({
            abi: factoryAbi,
            functionName: "deployProxy",
            args: [RESOLVER_IMPL, BigInt(pending.salt), init],
          }),
        },
        {
          to: REGISTRAR,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "register",
            args: [pending.label, address, pending.secret, zeroAddress, pending.resolver, DURATION, USDC, zeroHash],
          }),
        },
        {
          to: REVERSE_REGISTRAR,
          data: encodeFunctionData({
            abi: reverseAbi,
            functionName: "setName",
            args: [`${pending.label}.eth`],
          }),
        },
      ]);

      storePending(null);
      setMsg({ ok: true, text: `You now own ${pending.label}.eth and it is set as your primary name.` });
      notification.success("Registered");
      setName("");
      await refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
      notification.error(humanError(e));
    } finally {
      setBusy("");
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  const balance = usdc.data ?? 0n;
  const statusText = !loaded
    ? "checking…"
    : !labelOk
      ? "name needs 3+ characters"
      : available.data === true
        ? "available"
        : available.data === false
          ? "taken"
          : "checking…";

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-4 p-4">
      <h1 className="text-2xl font-bold">Get a .eth name</h1>
      <p className="text-sm opacity-70">Register a one-year name, paid in USDC.</p>

      <div className="card bg-base-100 shadow">
        <div className="card-body gap-3">
          <label className="label" htmlFor="name">
            <span className="label-text">Name</span>
          </label>
          <div className="flex items-center gap-2">
            <input
              id="name"
              className="input input-bordered w-full"
              placeholder="satoshin"
              value={name}
              onChange={e => setName(e.target.value)}
              data-test="name"
            />
            <span className="opacity-70">.eth</span>
          </div>

          <div className="stats stats-horizontal bg-base-200">
            <div className="stat">
              <div className="stat-title">Status</div>
              <div className="stat-value text-lg" data-test="status">
                {statusText}
              </div>
            </div>
            <div className="stat">
              <div className="stat-title">One year</div>
              <div className="stat-value text-lg" data-test="price">
                {priceTotal > 0n ? `${formatUnits(priceTotal, 6)} USDC` : "—"}
              </div>
            </div>
          </div>

          <div className="text-sm">
            USDC balance: <b data-test="usdc-balance">{formatUnits(balance, 6)} USDC</b>
          </div>

          <button
            className="btn btn-primary"
            onClick={start}
            disabled={!!busy || !labelOk || available.data !== true || priceTotal <= 0n}
            data-test="start"
          >
            {busy === "start" ? "Signing…" : "Start"}
          </button>

          {pending && (
            <div className="flex flex-col gap-2">
              <div className="text-sm">
                {waitDone
                  ? `Waiting period over for ${pending.label}.eth.`
                  : `Waiting ${remaining}s for the commitment to age…`}
              </div>
              <progress className="progress progress-primary w-full" value={elapsed} max={waitTotal} />
              <button className="btn btn-primary" onClick={finish} disabled={!waitDone || !!busy} data-test="finish">
                {busy === "finish" ? "Signing…" : "Finish"}
              </button>
              <button className="btn btn-ghost btn-sm" onClick={() => storePending(null)} disabled={!!busy}>
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body">
          <div className="text-sm">Primary name</div>
          <b data-test="primary">{primaryName || "none"}</b>
        </div>
      </div>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : msg ? "text-success" : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

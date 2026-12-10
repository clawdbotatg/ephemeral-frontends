"use client";

import { useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import {
  concat,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  numberToHex,
  parseAbi,
  toHex,
  type Address,
  type Hex,
} from "viem";
import {
  useAccount,
  useBalance,
  usePublicClient,
  useReadContract,
  useWriteContract,
} from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";
import { useTransactor } from "~~/hooks/scaffold-eth";

/* ------------------------------- contracts ------------------------------- */

const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81"; // ETHRegistrar (ENS v2)
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2"; // VerifiableFactory
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5"; // PermissionedResolver
const REVERSE_REGISTRAR: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 decimals

const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
const ZERO_HASH: Hex =
  "0x0000000000000000000000000000000000000000000000000000000000000000";
const DURATION = 365n * 24n * 60n * 60n; // one year, seconds
const COIN_TYPE = 60n;

/* the hex digit 1 written 64 times — exactly as checked on chain */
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
  "function predictProxyAddress(address deployer, uint256 salt) view returns (address)",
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

/* -------------------------------- helpers -------------------------------- */

const STORE_KEY = "ensv2-reservation";

type Saved = {
  label: string;
  secret: Hex; // 0x hex, 32 bytes
  salt: string; // decimal string
  resolver: Address;
  price: string; // decimal string, 6 decimals
  startedAt: number; // ms, when the commit landed
  ageMs: number;
};

function randHex(n: number): Hex {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

function clean(raw: string): string {
  let v = raw.trim().toLowerCase();
  if (v.endsWith(".eth")) v = v.slice(0, -4);
  return v.replace(/[^a-z0-9-]/g, "");
}

function errText(e: unknown): string {
  const m = (e as any)?.message ?? "";
  if (/reject|denied|cancel|user denied/i.test(m)) return "Cancelled in your wallet.";
  const short = (e as any)?.shortMessage;
  if (short) return String(short);
  if (/execution reverted|revert/i.test(m)) return "The wallet refused it — it reverted on chain.";
  return m ? String(m).slice(0, 160) : "It failed.";
}

function dnsName(label: string): Hex {
  const labelBytes = toHex(label);
  return concat([
    numberToHex(labelBytes.length / 2 - 1, { size: 1 }),
    labelBytes,
    "0x03",
    toHex("eth"),
    "0x00",
  ]);
}

/* ---------------------------------- app ---------------------------------- */

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const me = address as Hex | undefined;
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [name, setName] = useState("");
  const [saved, setSaved] = useState<Saved | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const label = useMemo(() => clean(name), [name]);
  const labelOk = label.length >= 3;
  const onMainnet = chainId === 1;
  const pending = saved !== null;

  /* reads ------------------------------------------------------------ */

  const avail = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [label],
    query: { enabled: !!address && onMainnet && labelOk, retry: false },
  });

  const priceRead = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [label, DURATION, USDC],
    query: {
      enabled: !!address && onMainnet && labelOk && avail.data === true,
      retry: false,
    },
  });

  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: me ? [me] : undefined,
    query: { enabled: !!me && onMainnet },
  });

  const eth = useBalance({ address, query: { enabled: !!address && onMainnet } });

  const primaryRead = useReadContract({
    address: UNIVERSAL,
    abi: universalAbi,
    functionName: "reverse",
    args: me ? [me as Hex, COIN_TYPE] : undefined,
    query: { enabled: !!me && onMainnet, retry: false },
  });

  const ageRead = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "MIN_COMMITMENT_AGE",
    query: { enabled: onMainnet, retry: false },
  });

  /* restore a reservation made before a reload ------------------------ */

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORE_KEY);
      if (raw) setSaved(JSON.parse(raw) as Saved);
    } catch {}
  }, []);

  /* countdown -------------------------------------------------------- */

  useEffect(() => {
    if (!saved) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [saved]);

  const ageMs = saved ? saved.ageMs : Number(ageRead.data ?? 60n) * 1000;
  const deadline = saved ? saved.startedAt + saved.ageMs + 3000 : 0;
  const waitLeft = saved ? Math.max(0, deadline - now) : 0;
  const waitDone = !!saved && waitLeft <= 0;
  const pct = saved
    ? Math.min(100, Math.round(((now - saved.startedAt) / ageMs) * 100))
    : 0;

  /* derived numbers -------------------------------------------------- */

  const usdcBal = usdc.data ?? 0n;
  const priceArr = priceRead.data;
  const price = priceArr ? priceArr[0] + priceArr[1] : undefined;
  const priceStr = price !== undefined ? formatUnits(price, 6) : null;

  const statusText =
    !address || !onMainnet
      ? "—"
      : !labelOk
        ? "type at least 3 characters"
        : avail.status === "pending"
          ? "checking…"
          : avail.data === true
            ? "available"
            : avail.data === false
              ? "taken"
              : "check failed";

  const primaryText =
    !address || !onMainnet
      ? "—"
      : primaryRead.status === "pending"
        ? "…"
        : primaryRead.status === "success" && primaryRead.data && primaryRead.data[0]
          ? primaryRead.data[0]
          : "none";

  /* pre-checks ------------------------------------------------------- */

  const noUsdc = price !== undefined && usdcBal < price;
  const startProblem =
    !onMainnet
      ? "This app works on Ethereum."
      : !labelOk
        ? "Names are 3 characters or more."
        : avail.status === "pending"
          ? "Checking that name…"
          : avail.data === false
            ? "That name is taken."
            : avail.status === "error"
              ? "Could not check that name."
              : avail.data !== true
                ? "Checking that name…"
                : noUsdc
                  ? `Not enough USDC (${formatUnits(usdcBal, 6)}).`
                  : (eth.data?.value ?? 0n) < 300000000000000n
                    ? "Not enough ETH for gas."
                    : price === undefined
                      ? "Could not read the price."
                      : null;

  const finishProblem = !waitDone
    ? `Wait ${Math.ceil(waitLeft / 1000)}s more.`
    : !saved
      ? "Start first."
      : price !== undefined && usdcBal < price
        ? `Not enough USDC (${formatUnits(usdcBal, 6)}).`
        : (eth.data?.value ?? 0n) < 300000000n
          ? "Not enough ETH for gas."
          : null;

  /* actions ---------------------------------------------------------- */

  async function start() {
    if (!me || !publicClient || startProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      const secret = randHex(32);
      const saltBig = BigInt(randHex(32));

      const resolver = (await publicClient.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [me, saltBig],
      })) as Address;

      const commitment = (await publicClient.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [label, me, secret, ZERO_ADDRESS, resolver, DURATION, ZERO_HASH],
      })) as Hex;

      await writeTx(() =>
        writeContractAsync({
          address: REGISTRAR,
          abi: registrarAbi,
          functionName: "commit",
          args: [commitment],
        }),
      );

      const next: Saved = {
        label,
        secret,
        salt: saltBig.toString(),
        resolver,
        price: (price ?? 0n).toString(),
        startedAt: Date.now(),
        ageMs: Number(ageRead.data ?? 60n) * 1000,
      };
      window.localStorage.setItem(STORE_KEY, JSON.stringify(next));
      setSaved(next);
      setMsg({ ok: true, text: `${label}.eth reserved. Finish when the wait is over.` });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (!me || !saved || finishProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      const secret = saved.secret;
      const saltBig = BigInt(saved.salt);
      const resolver = saved.resolver;
      const pay = price !== undefined ? price : BigInt(saved.price);
      const full = `${saved.label}.eth`;

      const setAddressCall = encodeFunctionData({
        abi: resolverAbi,
        functionName: "setAddress",
        args: [dnsName(saved.label), COIN_TYPE, me],
      });
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [[{ account: me, roleBitmap: ALL_ROLES }], [setAddressCall]],
      });

      await sendBatch([
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [REGISTRAR, pay],
          }),
        },
        {
          to: FACTORY,
          data: encodeFunctionData({
            abi: factoryAbi,
            functionName: "deployProxy",
            args: [RESOLVER_IMPL, saltBig, init],
          }),
        },
        {
          to: REGISTRAR,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "register",
            args: [saved.label, me, secret, ZERO_ADDRESS, resolver, DURATION, USDC, ZERO_HASH],
          }),
        },
        {
          to: REVERSE_REGISTRAR,
          data: encodeFunctionData({
            abi: reverseAbi,
            functionName: "setName",
            args: [full],
          }),
        },
      ]);

      window.localStorage.removeItem(STORE_KEY);
      setSaved(null);
      setMsg({ ok: true, text: `${full} is yours.` });
      setName("");
      await Promise.all([
        avail.refetch(),
        usdc.refetch(),
        eth.refetch(),
        priceRead.refetch(),
        primaryRead.refetch(),
      ]);
      window.setTimeout(() => {
        primaryRead.refetch();
      }, 8000);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  /* views ------------------------------------------------------------ */

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onMainnet) return <p className="p-4">This app works on Ethereum mainnet.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <h1 className="text-xl font-bold">Get a .eth name</h1>

      <label className="flex flex-col gap-1">
        <span className="text-sm opacity-70">Name (without .eth)</span>
        <input
          className="input input-bordered w-full"
          placeholder="myname"
          value={name}
          disabled={pending}
          onChange={e => setName(e.target.value)}
          data-test="name"
        />
      </label>

      <div className="flex flex-col gap-1 text-sm">
        <p>
          <span className="opacity-70">Status:</span>{" "}
          <b data-test="status">{statusText}</b>
        </p>
        {priceStr !== null ? (
          <p>
            <span className="opacity-70">One year:</span>{" "}
            <b data-test="price">{priceStr} USDC</b>
          </p>
        ) : avail.data === true ? (
          <p className="opacity-70">Reading price…</p>
        ) : null}
        <p>
          <span className="opacity-70">Your USDC:</span>{" "}
          <b data-test="usdc">{formatUnits(usdcBal, 6)} USDC</b>
        </p>
        <p>
          <span className="opacity-70">Your ETH:</span>{" "}
          <b data-test="eth">{formatUnits(eth.data?.value ?? 0n, 18)} ETH</b>
        </p>
      </div>

      <div className="card bg-base-100 shadow p-4 gap-3 flex flex-col">
        <button
          className="btn btn-primary"
          onClick={start}
          disabled={busy || pending || !!startProblem}
          data-test="start"
        >
          {busy ? "Sign in your wallet…" : "Start"}
        </button>

        {saved && (
          <div className="flex flex-col gap-1">
            <p className="text-sm">
              Reserved: <b>{saved.label}.eth</b>
            </p>
            <progress className="progress progress-primary w-full" value={pct} max={100} />
            <p className="text-sm opacity-70" data-test="countdown">
              {waitDone ? "Ready." : `Wait ${Math.ceil(waitLeft / 1000)}s`}
            </p>
          </div>
        )}

        <button
          className="btn"
          onClick={finish}
          disabled={busy || !saved || !!finishProblem}
          data-test="finish"
        >
          {busy ? "Sign in your wallet…" : "Finish"}
        </button>

        {saved && !waitDone && (
          <p className="text-xs opacity-60">
            Finish opens when ENS lets you register — the first signature must settle.
          </p>
        )}

        {pending && (
          <button
            className="btn btn-ghost btn-sm"
            onClick={() => {
              window.localStorage.removeItem(STORE_KEY);
              setSaved(null);
              setMsg({ ok: false, text: "Reservation dropped." });
            }}
          >
            Drop reservation
          </button>
        )}
      </div>

      {(label || name) && startProblem && !pending && (
        <p className="text-sm opacity-70" data-test="hint">
          {startProblem}
        </p>
      )}
      {saved && !waitDone && (
        <p className="text-sm opacity-70" data-test="hint">
          {finishProblem}
        </p>
      )}

      <div
        className={msg && !msg.ok ? "alert alert-error text-sm" : "text-sm"}
        data-test="result"
      >
        {msg?.text}
      </div>

      <p>
        <span className="opacity-70">Primary name:</span>{" "}
        <b data-test="primary">{primaryText}</b>
      </p>
    </div>
  );
};

export default Home;

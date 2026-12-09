"use client";

import { useEffect, useState } from "react";
import type { NextPage } from "next";
import {
  concat,
  type Address,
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
import { sendBatch } from "~~/utils/safeBatch";

const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE_REGISTRAR: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL_RESOLVER: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 decimals

const DURATION = 31536000n; // one year
const ALL_ROLES = BigInt("0x" + "1".repeat(64));
const STORE_KEY = "ens-v2-pending";

const registrarAbi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)",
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

type Pending = {
  label: string;
  secret: `0x${string}`;
  salt: `0x${string}`;
  resolver: Address;
  price: string; // base units of USDC, as string to survive JSON
  readyAt: number; // ms epoch when finish is allowed
};

function randBytes32(): `0x${string}` {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return toHex(b);
}

function errMsg(e: any): string {
  const m: string = e?.shortMessage ?? e?.message ?? "";
  if (/reject|denied|cancel/i.test(m)) return "Cancelled.";
  return m || "It failed.";
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [label, setLabel] = useState("");
  const [debounced, setDebounced] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState<"start" | "finish" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // debounce the name input
  useEffect(() => {
    const t = setTimeout(() => setDebounced(label.trim().toLowerCase()), 400);
    return () => clearTimeout(t);
  }, [label]);

  // restore a pending commit between page loads
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return;
      const p = JSON.parse(raw) as Pending;
      // commitments expire after 24 h
      if (Date.now() - (p.readyAt - 63_000) > 86_400_000) {
        localStorage.removeItem(STORE_KEY);
        return;
      }
      setPending(p);
    } catch {}
  }, []);

  // tick while waiting for the commitment to mature
  useEffect(() => {
    if (!pending || now >= pending.readyAt) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [pending, now]);

  const labelOk = /^[a-z0-9-]{3,}$/.test(debounced);

  const avail = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [debounced],
    query: { enabled: labelOk && !!address },
  });

  const priceRead = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [debounced, DURATION, USDC],
    query: { enabled: labelOk && avail.data === true },
  });

  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && chainId === 1 },
  });

  const minAge = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "MIN_COMMITMENT_AGE",
    query: { enabled: chainId === 1 },
  });

  const primary = useReadContract({
    address: UNIVERSAL_RESOLVER,
    abi: universalAbi,
    functionName: "reverse",
    args: address ? ([address as `0x${string}`, 60n] as const) : undefined,
    query: { enabled: !!address && chainId === 1 },
  });

  const price =
    priceRead.data && Array.isArray(priceRead.data) ? priceRead.data[0] + priceRead.data[1] : null;
  const usdcBalance = usdc.data ?? 0n;

  const waitTotal = pending ? pending.readyAt - (pending.readyAt - Number(minAge.data ?? 60n) * 1000 - 3000) : 1;
  const remainingMs = pending ? Math.max(0, pending.readyAt - now) : 0;
  const waitPct = pending ? Math.min(100, Math.max(0, 100 - (remainingMs / Math.max(1, waitTotal)) * 100)) : 0;
  const waitOver = !pending || remainingMs <= 0;

  async function refetchAll() {
    await Promise.all([avail.refetch(), priceRead.refetch(), usdc.refetch(), primary.refetch()]);
  }

  async function start() {
    if (!address || !publicClient || !labelOk || avail.data !== true || price === null) return;
    setBusy("start");
    setMsg(null);
    try {
      const secret = randBytes32();
      const salt = randBytes32();
      const resolver = await publicClient.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [address, BigInt(salt)],
      });
      const commitment = await publicClient.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [debounced, address as `0x${string}`, secret, zeroAddress as `0x${string}`, resolver, DURATION, zeroHash],
      });
      await writeTx(() =>
        writeContractAsync({ address: REGISTRAR, abi: registrarAbi, functionName: "commit", args: [commitment] }),
      );
      const p: Pending = {
        label: debounced,
        secret,
        salt,
        resolver,
        price: price.toString(),
        readyAt: Date.now() + 3000 + Number(minAge.data ?? 60n) * 1000,
      };
      localStorage.setItem(STORE_KEY, JSON.stringify(p));
      setPending(p);
      setNow(Date.now());
      setLabel("");
      setDebounced("");
      await refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) });
    } finally {
      setBusy(null);
    }
  }

  async function finish() {
    if (!address || !pending || !waitOver || price === null) return;
    setBusy("finish");
    setMsg(null);
    try {
      const payAmount = BigInt(pending.price);
      const fullName = `${pending.label}.eth`;
      const dnsName = concat([
        numberToHex(toBytes(pending.label).length, { size: 1 }),
        toHex(pending.label),
        "0x03",
        toHex("eth"),
        "0x00",
      ]) as `0x${string}`;
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [
          [{ account: address, roleBitmap: ALL_ROLES }],
          [encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dnsName, 60n, address] })],
        ],
      });
      await sendBatch([
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [REGISTRAR as `0x${string}`, payAmount],
          }),
        },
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
            args: [
              pending.label,
              address as `0x${string}`,
              pending.secret as `0x${string}`,
              zeroAddress as `0x${string}`,
              pending.resolver as `0x${string}`,
              DURATION,
              USDC,
              zeroHash,
            ],
          }),
        },
        {
          to: REVERSE_REGISTRAR,
          data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [fullName] }),
        },
      ]);
      localStorage.removeItem(STORE_KEY);
      setPending(null);
      setMsg({ ok: true, text: `${fullName} is registered and set as your primary name.` });
      await refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) });
    } finally {
      setBusy(null);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  const status = !labelOk ? (label.trim() ? "at least 3 characters (a–z, 0–9, -)" : "") : avail.isFetching && avail.data === undefined ? "Checking…" : avail.data === true ? "available" : avail.data === false ? "taken" : "";
  const shortOnUsdc = pending ? usdcBalance < BigInt(pending.price) : false;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <h1 className="text-xl font-bold">Get a .eth name</h1>

      <p>
        Primary name: <b data-test="primary">{(primary.data?.[0] as string) || "none"}</b>
      </p>

      <label className="flex flex-col gap-1">
        <span className="text-sm opacity-70">Name (without .eth)</span>
        <div className="join w-full">
          <input
            className="input input-bordered join-item w-full"
            placeholder="myname"
            value={label}
            onChange={e => setLabel(e.target.value.toLowerCase())}
            data-test="name"
            disabled={!!pending}
          />
          <span className="join-item btn btn-disabled">.eth</span>
        </div>
      </label>

      <p data-test="status">{status}</p>

      <p>
        One year: <b data-test="price">{price !== null ? `${formatUnits(price, 6)} USDC` : "—"}</b>
      </p>

      <p>
        Your USDC: <b data-test="usdc-balance">{formatUnits(usdcBalance, 6)} USDC</b>
      </p>

      {!pending ? (
        <button
          className="btn btn-primary"
          onClick={start}
          disabled={busy !== null || !labelOk || avail.data !== true || price === null}
          data-test="start"
        >
          {busy === "start" ? "Sign in your wallet…" : "Start"}
        </button>
      ) : (
        <div className="card bg-base-100 shadow p-4 flex flex-col gap-2">
          <p>
            Committed <b>{pending.label}.eth</b>.
          </p>
          {!waitOver ? (
            <>
              <progress className="progress progress-primary w-full" value={waitPct} max={100} data-test="progress" />
              <p className="text-sm opacity-70">
                Wait for the commitment to mature: {Math.ceil(remainingMs / 1000)} s left.
              </p>
            </>
          ) : (
            <p className="text-sm">You can finish now.</p>
          )}
          {shortOnUsdc && (
            <p className="text-sm text-error">
              Not enough USDC — you need {formatUnits(BigInt(pending.price), 6)} USDC.
            </p>
          )}
          <button
            className="btn btn-primary"
            onClick={finish}
            disabled={busy !== null || !waitOver || shortOnUsdc}
            data-test="finish"
          >
            {busy === "finish" ? "Sign in your wallet…" : "Finish"}
          </button>
        </div>
      )}

      <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

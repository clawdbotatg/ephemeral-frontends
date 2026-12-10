"use client";

import { useEffect, useState } from "react";
import type { NextPage } from "next";
import {
  concat,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  numberToHex,
  parseAbi,
  stringToHex,
  type Address,
  type Hex,
  zeroAddress,
  zeroHash,
} from "viem";
import { useAccount, useBlock, usePublicClient, useReadContract, useWriteContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";
import { useTransactor } from "~~/hooks/scaffold-eth";
import { notification } from "~~/utils/scaffold-eth";

const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE_REGISTRAR: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL_RESOLVER: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // Ethereum, 6 decimals

const DURATION = 365n * 24n * 60n * 60n; // one year, in seconds
const SLACK_S = 15; // generous slack: the chain clock is the source of truth
const ALL_ROLES = BigInt("0x" + "1".repeat(64));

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

const proxyLogicAbi = parseAbi(["function initialize(address implementation, bytes data)"]);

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

function randHex(bytes: number): Hex {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return `0x${Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function dnsName(label: string): Hex {
  const labelHex = stringToHex(label);
  const len = (labelHex.length - 2) / 2;
  return concat([numberToHex(len, { size: 1 }), labelHex, "0x03", "0x657468", "0x00"]);
}

function humanError(e: unknown): string {
  const m = String((e as any)?.shortMessage ?? (e as any)?.message ?? e);
  if (/reject|denied|cancel/i.test(m)) return "Cancelled in the wallet.";
  if (/CommitmentTooOld/i.test(m)) return "The reservation expired. Press Start again.";
  if (/CommitmentNotOld|CommitmentTooNew/i.test(m)) return "Too early — wait for the timer to run out.";
  if (/insufficient|balance/i.test(m)) return "Not enough USDC.";
  return (e as any)?.shortMessage ?? "It failed. Nothing was changed.";
}

function Wait({ leftSec }: { leftSec: number }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-sm opacity-70" data-test="wait-left">
        {leftSec > 0 ? `${leftSec}s until you can finish` : "Ready"}
      </span>
    </div>
  );
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const client = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [name, setName] = useState("");
  const [busy, setBusy] = useState<"start" | "finish" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  const storeKey = address ? `ens-v2-pending:${address.toLowerCase()}` : null;
  const block = useBlock(); // re-renders every block: the chain clock, not the browser clock
  const blockTs = block.data?.timestamp;
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!storeKey) {
      setPending(null);
      return;
    }
    try {
      const raw = localStorage.getItem(storeKey);
      setPending(raw ? (JSON.parse(raw) as Pending) : null);
    } catch {
      setPending(null);
    }
  }, [storeKey]);

  const onChain = chainId === 1;
  const label = name.trim().toLowerCase();
  const labelOk = /^[a-z0-9-]{3,}$/.test(label);

  const avail = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [label],
    query: { enabled: onChain && labelOk },
  });

  // getRegisterPrice reverts on taken names, so only read it when the name is free.
  const price = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [label, DURATION, USDC],
    query: { enabled: onChain && labelOk && avail.data === true, retry: 0 },
  });

  const minAge = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "MIN_COMMITMENT_AGE",
    query: { enabled: onChain },
  });

  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });

  const primary = useReadContract({
    address: UNIVERSAL_RESOLVER,
    abi: universalAbi,
    functionName: "reverse",
    args: address ? [address as Hex, 60n] : undefined,
    query: { enabled: !!address, retry: 0 },
  });

  const have = usdc.data ?? 0n;
  const total = price.data ? price.data[0] + price.data[1] : 0n;
  const ageSec = Number(minAge.data ?? 60n) + SLACK_S;
  const chainNow = blockTs !== undefined ? Number(blockTs) : null;
  const leftSec = pending && chainNow !== null ? Math.max(ageSec - (chainNow - pending.startedAt), 0) : null;
  const ready = pending !== null && leftSec === 0;
  const pendingPrice = pending ? BigInt(pending.price) : 0n;

  const startProblem = !labelOk
    ? "A name is 3 characters or more (a–z, 0–9, hyphen)."
    : avail.data === false
      ? "That name is taken."
      : avail.data !== true || total === 0n
        ? null
        : have < total
          ? `You need ${formatUnits(total, 6)} USDC.`
          : null;

  const finishProblem = !pending
    ? null
    : !ready
      ? "Wait for the timer."
      : have < pendingPrice
        ? `You need ${formatUnits(pendingPrice, 6)} USDC.`
        : null;

  async function refresh() {
    await Promise.all([avail.refetch(), price.refetch(), usdc.refetch(), primary.refetch()]);
  }

  async function runStart() {
    if (!address || !labelOk || avail.data !== true || total === 0n || !client) return;
    setBusy("start");
    setMsg(null);
    try {
      const secret = randHex(32);
      const salt = BigInt(randHex(16));
      const resolver = (await client.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [address, salt],
      })) as Address;
      const commitment = (await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [label, address, secret, zeroAddress, resolver, DURATION, zeroHash],
      })) as Hex;
      await writeTx(() =>
        writeContractAsync({ address: REGISTRAR, abi: registrarAbi, functionName: "commit", args: [commitment] }),
      );
      // startedAt in chain seconds: the countdown reads block timestamps, so both must be in the same units.
      const p: Pending = {
        label,
        secret,
        salt: salt.toString(),
        resolver,
        price: total.toString(),
        startedAt: blockTs !== undefined ? Number(blockTs) : Math.floor(Date.now() / 1000),
      };
      if (storeKey) localStorage.setItem(storeKey, JSON.stringify(p));
      setPending(p);
      setMsg({ ok: true, text: `Reserved ${label}.eth. Finish once the timer runs out.` });
      notification.success(`Reserved ${label}.eth.`);
      await refresh();
    } catch (e) {
      // A failed Start may still have left a commit on chain; keep the record so Finish can try.
      if (storeKey && !localStorage.getItem(storeKey)) {
        const fallback: Pending = {
          label,
          secret: randHex(32),
          salt: BigInt(randHex(16)).toString(),
          resolver: zeroAddress,
          price: total.toString(),
          startedAt: Math.floor(Date.now() / 1000),
        };
        localStorage.setItem(storeKey, JSON.stringify(fallback));
        setPending(fallback);
      }
      setMsg({ ok: false, text: humanError(e) });
    } finally {
      setBusy(null);
    }
  }

  async function runFinish() {
    if (!address || !pending || !ready) return;
    setBusy("finish");
    setMsg(null);
    try {
      const salt = BigInt(pending.salt);
      const amount = pendingPrice;
      const fullName = `${pending.label}.eth`;
      const resolverInit = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [
          [{ account: address, roleBitmap: ALL_ROLES }],
          [
            encodeFunctionData({
              abi: resolverAbi,
              functionName: "setAddress",
              args: [dnsName(pending.label), 60n, address as Hex],
            }),
          ],
        ],
      });
      const initData = encodeFunctionData({
        abi: proxyLogicAbi,
        functionName: "initialize",
        args: [RESOLVER_IMPL, resolverInit],
      });
      await sendBatch([
        {
          to: USDC,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REGISTRAR, amount] }),
        },
        {
          to: FACTORY,
          data: encodeFunctionData({
            abi: factoryAbi,
            functionName: "deployProxy",
            args: [RESOLVER_IMPL, salt, initData],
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
          data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [fullName] }),
        },
      ]);
      if (storeKey) localStorage.removeItem(storeKey);
      setPending(null);
      setMsg({ ok: true, text: `${fullName} is registered and set as the wallet's primary name.` });
      notification.success(`${fullName} registered.`);
      setName("");
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: humanError(e) });
    } finally {
      setBusy(null);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onChain) return <p className="p-4">This app works on Ethereum.</p>;

  const primaryName = primary.data ? primary.data[0] || "none" : "none";

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">Get a .eth name</h1>
        <p className="text-sm opacity-70">ENS v2: reserve, then pay one year in USDC.</p>
      </div>

      <div className="stats stats-vertical bg-base-200 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title">Primary name</div>
          <div className="stat-value text-lg" data-test="primary">
            {primaryName}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">One year</div>
          <div className="stat-value text-lg" data-test="price">
            {total > 0n ? `${formatUnits(total, 6)} USDC` : "—"}
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Your USDC</div>
          <div className="stat-value text-lg" data-test="usdc">
            {formatUnits(have, 6)} USDC
          </div>
        </div>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-sm font-medium">Name</span>
        <div className="flex items-center gap-2">
          <input
            className="input input-bordered flex-1"
            placeholder="myname"
            value={name}
            onChange={(e) => setName(e.target.value)}
            data-test="name"
          />
          <span className="opacity-70">.eth</span>
        </div>
      </label>

      {name.trim() !== "" && (
        <div className="text-sm" data-test="status">
          {!labelOk
            ? "3 characters or more"
            : avail.data === true
              ? "available"
              : avail.data === false
                ? "taken"
                : "checking…"}
        </div>
      )}

      {!pending ? (
        <>
          {startProblem && <p className="text-sm opacity-70">{startProblem}</p>}
          <button
            className="btn btn-primary"
            onClick={runStart}
            disabled={busy !== null || !!startProblem}
            data-test="start"
          >
            {busy === "start" ? "Sign in your wallet…" : "Start"}
          </button>
        </>
      ) : (
        <div className="card bg-base-100 shadow">
          <div className="card-body gap-3 p-4">
            <p className="text-sm">
              <b>{pending.label}.eth</b> is reserved for {formatUnits(pendingPrice, 6)} USDC.
            </p>
            {!ready && <Wait leftSec={leftSec ?? ageSec} />}
            {finishProblem && <p className="text-sm opacity-70">{finishProblem}</p>}
            <button
              className="btn btn-primary"
              onClick={runFinish}
              disabled={busy !== null || !!finishProblem}
              data-test="finish"
            >
              {busy === "finish" ? "Sign in your wallet…" : "Finish"}
            </button>
          </div>
        </div>
      )}

      <div data-test="result" className={msg && !msg.ok ? "text-error" : msg?.ok ? "text-success" : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

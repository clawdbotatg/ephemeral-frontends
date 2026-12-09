import { useCallback, useEffect, useMemo, useState } from "react";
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
import { useQuery } from "@tanstack/react-query";
import { useClient, errText, send, type Call } from "./tx";
import { useBalance } from "wagmi";
import { Box, Gate, Go, Only, Progress, Result, White } from "./ui";

/* ---- ENS v2 on Ethereum (1). Registration is paid in USDC. ---- */

const REG: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE_REG: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 decimals

const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
const ZERO_HASH: Hex =
  "0x0000000000000000000000000000000000000000000000000000000000000000";
const DURATION = 31_536_000n; // one year, seconds
const COIN_ETH = 60n;
// copied exactly: the hex digit 1 written 64 times
const ALL_ROLES = BigInt("0x" + "1".repeat(64));
const KEY = "ens-v2-pending-v1";
// extra grace on top of MIN_COMMITMENT_AGE so Finish never reverts early
const GRACE_S = 6;

const registrarAbi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) view returns (bytes32)",
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)",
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

function utf8(s: string): Hex {
  const h = toHex(s);
  return (h.startsWith("0x") ? h : `0x${h}`) as Hex;
}

/** DNS wire form of "label.eth": len|label|len|eth|00 */
function dnsName(label: string): Hex {
  let out: Hex = "0x";
  for (const part of `${label}.eth`.split(".")) {
    const b = utf8(part);
    out = concat([out, numberToHex((b.length - 2) / 2, { size: 1 }), b]);
  }
  return concat([out, "0x00"]);
}

function randHex(n: number): Hex {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return `0x${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}` as Hex;
}

type Pending = {
  label: string;
  secret: Hex;
  salt: string; // decimal string
  resolver: Address;
  price: string; // decimal string, USDC base units
  startedAt: number; // ms, when commit landed
};

function loadPending(): Pending | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Pending;
    if (!p?.label || !p?.secret || !p?.salt || !p?.resolver) return null;
    return p;
  } catch {
    return null;
  }
}

export default function App() {
  return (
    <Gate title="Get a .eth name">
      {({ address, chainId }) =>
        chainId === 1 ? <Register safe={address} /> : <Only app="Get a .eth name" nets={[1]} />
      }
    </Gate>
  );
}

function Register({ safe }: { safe: Address }) {
  const client = useClient();
  const eth = useBalance({ address: safe });
  const [label, setLabel] = useState(() => loadPending()?.label ?? "");
  const [pending, setPending] = useState<Pending | null>(() => loadPending());
  const [busy, setBusy] = useState<"start" | "finish" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const clean = label.trim().toLowerCase();
  const labelOk = /^[a-z0-9][a-z0-9-]*$/.test(clean) && clean.length >= 3 && clean.length <= 64;
  const labelProblem =
    clean.length === 0
      ? null
      : labelOk
        ? null
        : "3 characters or more, letters, numbers and hyphens only, no \".eth\".";

  /* ---- reads ---- */

  const check = useQuery({
    queryKey: ["ens-check", safe, clean],
    enabled: labelOk,
    queryFn: async () => {
      const avail = await client.readContract({
        address: REG,
        abi: registrarAbi,
        functionName: "isAvailable",
        args: [clean],
      });
      if (!avail) return { available: false as const, price: undefined as bigint | undefined };
      // a price read failure must not hide the "available" answer
      let price: bigint | undefined;
      try {
        const p = await client.readContract({
          address: REG,
          abi: registrarAbi,
          functionName: "getRegisterPrice",
          args: [clean, DURATION, USDC],
        });
        const [base, premium] = p as readonly [bigint, bigint];
        price = base + premium;
      } catch {}
      return { available: true as const, price };
    },
  });

  const balance = useQuery({
    queryKey: ["ens-usdc", safe],
    queryFn: () =>
      client.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
  });

  const minAge = useQuery({
    queryKey: ["ens-minage"],
    queryFn: () =>
      client.readContract({
        address: REG,
        abi: registrarAbi,
        functionName: "MIN_COMMITMENT_AGE",
      }),
  });

  const primary = useQuery({
    queryKey: ["ens-primary", safe],
    retry: false,
    queryFn: async () => {
      try {
        const r = await client.readContract({
          address: UNIVERSAL,
          abi: universalAbi,
          functionName: "reverse",
          args: [safe, COIN_ETH],
        });
        const name = Array.isArray(r) ? (r as unknown[])[0] : r;
        return typeof name === "string" && name.length > 0 ? name : "none";
      } catch {
        return "none";
      }
    },
  });

  const refreshAll = useCallback(async () => {
    await Promise.all([check.refetch(), balance.refetch(), primary.refetch(), minAge.refetch()]);
  }, [check, balance, primary, minAge]);

  useEffect(() => {
    try {
      if (pending) localStorage.setItem(KEY, JSON.stringify(pending));
      else localStorage.removeItem(KEY);
    } catch {}
  }, [pending]);

  /* the wait clock */
  const waitS = Number(minAge.data ?? 60n) + GRACE_S;
  const endsAt = pending ? pending.startedAt + waitS * 1000 : 0;
  const leftMs = pending ? Math.max(0, endsAt - now) : 0;
  const waitOver = !!pending && leftMs === 0;

  useEffect(() => {
    if (!pending || leftMs === 0) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [pending, leftMs]);

  const have = balance.data ?? 0n;
  const price = check.data?.available ? check.data.price : undefined;
  const committedHere = !!pending && pending.label === clean;

  /* what to show in the status / price slots */
  const status =
    !clean
      ? ""
      : labelProblem
        ? ""
        : check.isFetching && !check.data
          ? "checking…"
          : check.isError
            ? "unknown"
            : check.data?.available
              ? "available"
              : "taken";

  const startProblem = useMemo(() => {
    if (!clean) return "Enter a name.";
    if (labelProblem) return labelProblem;
    if (check.isFetching && !check.data) return "Checking…";
    if (check.isError) return "Could not read the registrar.";
    if (check.data && !check.data.available) return `${clean}.eth is taken.`;
    if (check.data?.available && !check.data.price) return "Could not read the price.";
    if (price !== undefined && price > have) return "Not enough USDC.";
    if (busy) return null;
    return null;
  }, [clean, labelProblem, check, price, have, busy]);

  const finishProblem = useMemo(() => {
    if (!pending) return "Start first: commit reserves the name.";
    if (!committedHere) return "Finish the name you committed to, or start over.";
    if (!waitOver) return "Wait for the commitment to mature.";
    if (BigInt(pending.price) > have) return "Not enough USDC.";
    if (busy) return null;
    return null;
  }, [pending, committedHere, waitOver, have, busy]);

  /* ---- one signature: commit ---- */

  async function start() {
    if (startProblem || price === undefined) return;
    setBusy("start");
    setMsg(null);
    try {
      const secret = randHex(32);
      const salt = BigInt(randHex(32));
      const resolver = await client.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [safe, salt],
      });
      const commitment = await client.readContract({
        address: REG,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [clean, safe, secret, ZERO_ADDRESS, resolver, DURATION, ZERO_HASH],
      });
      await send([
        {
          to: REG,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "commit",
            args: [commitment],
          }),
        },
      ]);
      setPending({
        label: clean,
        secret,
        salt: salt.toString(),
        resolver,
        price: price.toString(),
        startedAt: Date.now(),
      });
      setNow(Date.now());
      setMsg({ ok: true, text: `Committed ${clean}.eth. Come back when the wait is over.` });
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  /* ---- second signature: approve + resolver + register + reverse, in one batch ---- */

  async function finish() {
    if (finishProblem || !pending) return;
    const spend = BigInt(pending.price);
    setBusy("finish");
    setMsg(null);
    try {
      const full = `${pending.label}.eth`;
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [
          [{ account: safe, roleBitmap: ALL_ROLES }],
          [
            encodeFunctionData({
              abi: resolverAbi,
              functionName: "setAddress",
              args: [dnsName(pending.label), COIN_ETH, safe],
            }),
          ],
        ],
      });
      const calls: Call[] = [
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [REG, spend],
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
          to: REG,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "register",
            args: [pending.label, safe, pending.secret, ZERO_ADDRESS, pending.resolver, DURATION, USDC, ZERO_HASH],
          }),
        },
        {
          to: REVERSE_REG,
          data: encodeFunctionData({
            abi: reverseAbi,
            functionName: "setName",
            args: [full],
          }),
        },
      ];
      await send(calls);
      setPending(null);
      setLabel("");
      setMsg({ ok: true, text: `${full} is yours and is set as the wallet's primary name.` });
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function startOver() {
    setPending(null);
    setLabel("");
    setMsg(null);
    try {
      localStorage.removeItem(KEY);
    } catch {}
    await refreshAll();
  }

  const priceText = price !== undefined ? `${formatUnits(price, 6)} USDC` : "";
  const haveText = formatUnits(have, 6);

  return (
    <div className="stack">
      <p className="fine">
        You have <b data-test="eth">{formatUnits(eth.data?.value ?? 0n, 18)} ETH</b> and{" "}
        <b data-test="usdc">{haveText} USDC</b>. Registration is paid in USDC.
      </p>
      <p className="fine">
        Primary name{" "}
        <b data-test="primary">{primary.data ?? "none"}</b>
      </p>

      <Box
        placeholder="alice"
        value={label}
        onChange={(e) => {
          setLabel(e.target.value.replace(/\.eth$/i, ""));
          setMsg(null);
        }}
        data-test="name"
      />
      <p className="fine">
        <b data-test="status">{status}</b>
        {check.data?.available && price !== undefined && (
          <>
            {" · one year costs "}
            <b data-test="price">{priceText}</b>
            <br />≈ ${Number(formatUnits(price, 6)).toFixed(2)} (USDC ≈ $1)
          </>
        )}
        {check.data?.available && price === undefined && " · price unavailable"}
      </p>
      {labelProblem && <p className="err">{labelProblem}</p>}
      {check.data && !check.data.available && !labelProblem && (
        <p className="fine">Pick another name — {clean}.eth is already registered.</p>
      )}

      <Go
        onClick={start}
        busy={busy === "start"}
        disabled={!!startProblem}
        data-test="start"
      >
        Start
      </Go>

      {pending && (
        <div className="stack">
          <p className="fine">
            Committed <b>{pending.label}.eth</b> · one year for{" "}
            {formatUnits(BigInt(pending.price), 6)} USDC
          </p>
          {!waitOver ? (
            <Progress startedAt={pending.startedAt} ms={waitS * 1000} label="Commitment" exact />
          ) : (
            <p className="fine">The commitment has matured. Finish to register it.</p>
          )}
          <Go
            onClick={finish}
            busy={busy === "finish"}
            disabled={!!finishProblem}
            data-test="finish"
          >
            Finish
          </Go>
          {finishProblem && waitOver && <p className="fine">{finishProblem}</p>}
          <White onClick={startOver} data-test="start-over">
            Start over
          </White>
        </div>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

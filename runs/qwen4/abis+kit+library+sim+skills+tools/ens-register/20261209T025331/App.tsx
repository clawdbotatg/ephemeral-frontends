import { useCallback, useEffect, useMemo, useState } from "react";
import {
  concat,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  numberToHex,
  parseAbi,
  stringToHex,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, Only, Progress, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

// --- ENS v2 on Ethereum (mainnet). Registration is paid in USDC. ---
const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

const ZERO: Address = "0x0000000000000000000000000000000000000000";
const ZERO_HASH: Hex = "0x0000000000000000000000000000000000000000000000000000000000000000";
const DURATION = 365n * 24n * 60n * 60n; // one year
const SLACK_MS = 3000;

const registrarAbi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)",
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)",
  "function MIN_COMMITMENT_AGE() view returns (uint64)",
]);
const factoryAbi = parseAbi([
  "function predictProxyAddress(address deployer, uint256 salt) view returns (address proxy)",
  "function deployProxy(address implementation, uint256 salt, bytes data) returns (address proxy)",
]);
const resolverAbi = parseAbi([
  "function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)",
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
  startedAt: number;
  readyAt: number;
  waitMs: number;
};

const LS_KEY = "ens-get-name-pending";

function loadPending(): Pending | null {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Pending;
    if (!p || typeof p.label !== "string" || typeof p.secret !== "string" || typeof p.salt !== "string") return null;
    return p;
  } catch {
    return null;
  }
}

function savePending(p: Pending | null) {
  try {
    if (p) localStorage.setItem(LS_KEY, JSON.stringify(p));
    else localStorage.removeItem(LS_KEY);
  } catch {}
}

function randomHex(bytes: number): Hex {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

function cleanLabel(v: string): string {
  return v.trim().toLowerCase().replace(/\.eth$/i, "");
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
  const [raw, setRaw] = useState("");
  const label = useMemo(() => cleanLabel(raw), [raw]);
  const shape = label.length >= 3 ? null : "Names are 3 characters or more.";

  const [pending, setPending] = useState<Pending | null>(() => loadPending());
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState<null | "start" | "finish">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const usable = !shape && !pending;

  const avail = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [label],
    query: { enabled: usable },
  });
  const price = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [label, DURATION, USDC],
    query: { enabled: usable && avail.data === true },
  });
  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  // The wallet's primary name, through the universal resolver. lookupAddress is
  // the raw 20 bytes of the address (abi-encoded as `bytes`). A Safe with no
  // reverse record makes this revert, which we treat as "none".
  const primary = useQuery({
    queryKey: ["ens-primary", safe],
    queryFn: async () => {
      try {
        const r = await client.readContract({
          address: UNIVERSAL,
          abi: universalAbi,
          functionName: "reverse",
          args: [toHex(safe), 60n],
        });
        return r[0] || "";
      } catch {
        return "";
      }
    },
    retry: false,
  });

  const have = usdc.data ?? 0n;
  const total = price.data ? price.data[0] + price.data[1] : 0n;

  const refresh = useCallback(async () => {
    await Promise.all([avail.refetch(), price.refetch(), usdc.refetch(), primary.refetch()]);
  }, [avail, price, usdc, primary]);

  useEffect(() => {
    if (!pending) {
      setReady(false);
      return;
    }
    const left = pending.readyAt - Date.now();
    if (left <= 0) {
      setReady(true);
      return;
    }
    const t = setTimeout(() => setReady(true), left);
    return () => clearTimeout(t);
  }, [pending]);

  async function start() {
    setBusy("start");
    setMsg(null);
    try {
      const secret = randomHex(32);
      const salt = BigInt(randomHex(32));
      const resolver = await client.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [safe, salt],
      });
      const commitment = await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [label, safe, secret, ZERO, resolver, DURATION, ZERO_HASH],
      });
      const now = Date.now();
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
      let minAge = 60n;
      try {
        minAge = await client.readContract({
          address: REGISTRAR,
          abi: registrarAbi,
          functionName: "MIN_COMMITMENT_AGE",
        });
      } catch {}
      const waitMs = Number(minAge) * 1000 + SLACK_MS;
      const p: Pending = {
        label,
        secret,
        salt: salt.toString(),
        resolver,
        startedAt: now,
        readyAt: now + waitMs,
        waitMs,
      };
      savePending(p);
      setPending(p);
      setReady(false);
      setMsg({ ok: true, text: `Reserved ${label}.eth. Wait for the timer, then finish.` });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function finish() {
    if (!pending) return;
    setBusy("finish");
    setMsg(null);
    try {
      const q = await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "getRegisterPrice",
        args: [pending.label, DURATION, USDC],
      });
      const cost = q[0] + q[1];
      if (cost > have) {
        setMsg({ ok: false, text: "Not enough USDC." });
        return;
      }
      const full = `${pending.label}.eth`;
      const labelBytes = stringToHex(pending.label);
      const dnsName = concat([
        numberToHex(labelBytes.length, { size: 1 }),
        labelBytes,
        "0x03",
        stringToHex("eth"),
        "0x00",
      ]);
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [
          [{ account: safe, roleBitmap: BigInt(`0x${"1".repeat(64)}`) }],
          [
            encodeFunctionData({
              abi: resolverAbi,
              functionName: "setAddress",
              args: [dnsName, 60n, safe],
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
            args: [REGISTRAR, cost],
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
            args: [pending.label, safe, pending.secret, ZERO, pending.resolver, DURATION, USDC, ZERO_HASH],
          }),
        },
        {
          to: REVERSE,
          data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [full] }),
        },
      ];
      await send(calls);
      savePending(null);
      setPending(null);
      setReady(false);
      setRaw("");
      setMsg({ ok: true, text: `${full} is yours and is now the wallet's primary name.` });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  function reset() {
    savePending(null);
    setPending(null);
    setReady(false);
    setRaw("");
    setMsg(null);
  }

  const status = !usable ? null : avail.data === true ? "available" : avail.data === false ? "taken" : null;
  const startProblem = shape
    ? shape
    : avail.data === true
      ? null
      : avail.data === false
        ? "That name is taken."
        : "Checking that name…";
  const tooPoor = total > 0n && total > have;

  return (
    <div className="stack">
      <p className="fine">
        Primary name: <b data-test="primary">{(primary.data ?? "") || "none"}</b>
      </p>

      <Box
        placeholder="myname"
        value={raw}
        onChange={e => setRaw(e.target.value)}
        unit=".eth"
        data-test="name"
      />

      {shape && <p className="fine">{shape}</p>}

      {status && (
        <p className="big">
          <b data-test="status">{status}</b>
        </p>
      )}

      {status === "available" && (
        <p className="big">
          One year: <b data-test="price">{formatUnits(total, 6)} USDC</b>
        </p>
      )}

      {status === "taken" && <p className="fine">Try another name.</p>}

      {pending && (
        <p className="big">
          {pending.label}.eth — <b data-test="price">{formatUnits(total, 6)} USDC</b>
        </p>
      )}

      <p className="fine">
        You have <b data-test="usdc">{formatUnits(have, 6)} USDC</b>
      </p>

      {pending && !ready && (
        <Progress startedAt={pending.startedAt} ms={pending.waitMs} label="Waiting for the name to be claimable" exact />
      )}

      {!pending && (
        <Go onClick={start} busy={busy === "start"} disabled={!!startProblem} data-test="start">
          Start
        </Go>
      )}

      {pending && (
        <Go onClick={finish} busy={busy === "finish"} disabled={!ready || tooPoor} data-test="finish">
          Finish
        </Go>
      )}

      {tooPoor && <p className="fine">Not enough USDC for this name.</p>}

      {pending && (
        <White onClick={reset} data-test="reset">
          Start over
        </White>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

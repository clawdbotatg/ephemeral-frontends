import { useEffect, useState } from "react";
import {
  concat,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  numberToHex,
  parseAbi,
  parseUnits,
  stringToBytes,
  toHex,
  zeroAddress,
  zeroHash,
  type Address,
} from "viem";
import { useQuery } from "@tanstack/react-query";
import { useReadContract } from "wagmi";
import { useBalance } from "wagmi";
import { Box, Gate, Go, KV, Only, Progress, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE_REGISTRAR: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // payment token for the name
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; // the wallet holds ETH

const DURATION = 31536000n; // 365 days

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

const reverseRegistrarAbi = parseAbi(["function setName(string name) returns (bytes32)"]);

const universalAbi = parseAbi([
  "function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)",
]);

// Written as a plain ABI so the struct encoding is exact.
const resolverAbi = [
  {
    type: "function",
    name: "initialize",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "grants",
        type: "tuple[]",
        components: [
          { name: "account", type: "address" },
          { name: "roleBitmap", type: "uint256" },
        ],
      },
      { name: "calls", type: "bytes[]" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "setAddress",
    stateMutability: "nonpayable",
    inputs: [
      { name: "name", type: "bytes" },
      { name: "coinType", type: "uint256" },
      { name: "addressBytes", type: "bytes" },
    ],
    outputs: [],
  },
] as const;

const STORE = "ens-eth-start-v1";

type Pending = {
  label: string;
  secret: `0x${string}`;
  salt: `0x${string}`;
  resolver: Address;
  price: string; // base units as decimal string, never a float
  committedAt: number;
  minAge: number;
};

function loadPending(): Pending | null {
  try {
    const raw = localStorage.getItem(STORE);
    if (!raw) return null;
    const p = JSON.parse(raw) as Pending;
    if (!p || typeof p.label !== "string" || !p.secret || !p.salt || !p.resolver) return null;
    return p;
  } catch {
    return null;
  }
}

function dnsName(label: string): `0x${string}` {
  const labelBytes = stringToBytes(label);
  return toHex(
    concat([
      numberToHex(labelBytes.length, { size: 1 }),
      labelBytes,
      "0x03",
      stringToBytes("eth"),
      "0x00",
    ]),
  ) as `0x${string}`;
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

  const [name, setName] = useState("");
  const [pending, setPending] = useState<Pending | null>(() => loadPending());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [tick, setTick] = useState(() => Date.now());

  const label = name.trim().toLowerCase();
  const labelOk = /^[a-z0-9-]{3,}$/.test(label);
  const busyLabel = pending ? pending.label : label;

  // Reads
  const avail = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [busyLabel],
    query: { enabled: /^[a-z0-9-]{3,}$/.test(busyLabel) },
  });

  const minAge = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "MIN_COMMITMENT_AGE",
  });

  const eth = useBalance({ address: safe });
  // Price in ETH the wallet can pay. The quote is read in the payment token
  // (USDC) and converted with the oracle's own ratio, so no float is involved.
  const ratio = useReadContract({
    address: ORACLE,
    abi: oracleAbi,
    functionName: "getPaymentTokenRatio",
    args: [USDC],
  });
  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  function priceInEth(price: bigint | undefined): bigint | undefined {
    if (price === undefined || ratio.data === undefined) return undefined;
    const [numer, denom] = ratio.data as readonly [bigint, bigint];
    if (numer <= 0n || denom <= 0n) return undefined;
    return (price * denom + numer - 1n) / numer;
  }

  const priceQ = useQuery({
    queryKey: ["ens-price", busyLabel],
    enabled: avail.data === true,
    queryFn: async () => {
      const out = await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "getRegisterPrice",
        args: [busyLabel, DURATION, USDC],
      });
      const [base, premium] = out as readonly [bigint, bigint];
      return base + premium;
    },
  });

  const primaryQ = useQuery({
    queryKey: ["ens-primary", safe],
    queryFn: async () => {
      try {
        const out = await client.readContract({
          address: UNIVERSAL,
          abi: universalAbi,
          functionName: "reverse",
          args: [safe, 60n],
        });
        const p = (out as unknown as readonly unknown[])[0];
        return typeof p === "string" && p.length > 0 ? p : "";
      } catch {
        return "";
      }
    },
  });

  // Clock for the commitment wait
  useEffect(() => {
    if (!pending) return;
    const id = window.setInterval(() => setTick(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [pending]);

  function refresh() {
    avail.refetch();
    minAge.refetch();
    usdc.refetch();
    priceQ.refetch();
    primaryQ.refetch();
  }

  const ethBalance = eth.data?.value ?? 0n;
  const have = usdc.data ?? 0n;
  const price = priceQ.data;
  const priceEth = priceInEth(price);
  const startAt = pending ? pending.committedAt + 3000 : 0;
  const waitMs = pending ? pending.minAge * 1000 : 0;
  const waitOver = !!pending && tick >= startAt + waitMs;
  const secondsLeft = pending ? Math.max(0, Math.ceil((startAt + waitMs - tick) / 1000)) : 0;

  const statusText = pending
    ? "taken"
    : !/^[a-z0-9-]{3,}$/.test(busyLabel)
      ? busyLabel.length < 3 && busyLabel.length > 0
        ? "too short"
        : ""
      : avail.data === undefined
        ? "checking"
        : avail.data
          ? "available"
          : "taken";

  let problem: string | null = null;
  if (pending) {
    problem = null;
    if (statusText === "taken" && price === undefined) problem = null;
  } else {
    if (!labelOk) problem = "Names are 3 or more letters, numbers or dashes.";
    else if (statusText === "taken") problem = `${busyLabel}.eth is already taken.`;
    else if (
      statusText === "available" &&
      priceEth !== undefined &&
      priceEth > ethBalance
    )
      problem = "Not enough ETH to pay.";
  }

  async function start() {
    if (!labelOk) return;
    setBusy(true);
    setMsg(null);
    try {
      const secret = toHex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
      const salt = toHex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
      const resolver = await client.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [safe, BigInt(salt)],
      });
      const [base, premium] = (await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "getRegisterPrice",
        args: [label, DURATION, USDC],
      })) as readonly [bigint, bigint];
      const total = base + premium;
      const commitmentHash = await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [label, safe, secret, zeroAddress, resolver, DURATION, zeroHash],
      });

      await send([
        {
          to: REGISTRAR,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "commit",
            args: [commitmentHash],
          }),
        },
      ]);

      const next: Pending = {
        label,
        secret,
        salt,
        resolver,
        price: total.toString(),
        committedAt: Date.now(),
        minAge: Number(minAge.data ?? 60n),
      };
      localStorage.setItem(STORE, JSON.stringify(next));
      setPending(next);
      setTick(Date.now());
      setMsg({ ok: true, text: `Reserved ${label}.eth. Wait, then finish.` });
      refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (!pending) return;
    setBusy(true);
    setMsg(null);
    try {
      const amount = parseUnits(pending.price, 6);
      const setNameData = encodeFunctionData({
        abi: resolverAbi,
        functionName: "setAddress",
        args: [dnsName(pending.label), 60n, safe],
      });
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [
          [{ account: safe, roleBitmap: 2n ** 64n - 1n }],
          [setNameData],
        ],
      });
      const calls: Call[] = [
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [REGISTRAR, amount],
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
              safe,
              pending.secret,
              zeroAddress,
              pending.resolver,
              DURATION,
              USDC,
              zeroHash,
            ],
          }),
        },
        {
          to: REVERSE_REGISTRAR,
          data: encodeFunctionData({
            abi: reverseRegistrarAbi,
            functionName: "setName",
            args: [`${pending.label}.eth`],
          }),
        },
      ];
      await send(calls);
      localStorage.removeItem(STORE);
      setPending(null);
      setMsg({ ok: true, text: `${pending.label}.eth is yours for a year.` });
      setName("");
      refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  function cancel() {
    localStorage.removeItem(STORE);
    setPending(null);
    setMsg(null);
    refresh();
  }

  const statusValue =
    statusText === "available" || statusText === "taken" || statusText === "too short" || statusText === "checking"
      ? statusText
      : "";

  return (
    <div className="stack">
      <p className="fine">
        Primary name <b data-test="primary">{(primaryQ.data ?? "") || "none"}</b>
      </p>

      {!pending && (
        <>
          <h2>Register a .eth name</h2>
          <Box
            placeholder="alice"
            value={name}
            onChange={e => setName(e.target.value)}
            data-test="name"
          />
          <p className="fine">
            <b data-test="status">{statusValue}</b>
          </p>
          {price !== undefined && (
            <p className="fine">
              <b data-test="price">{priceEth !== undefined ? Number(formatUnits(priceEth, 18)).toFixed(6) : "?"} ETH</b> for one year
            </p>
          )}
          <p className="fine">
            You have <b data-test="balance">{formatUnits(ethBalance, 18)} ETH</b>
          </p>
          <KV
            rows={[
              ["Duration", "1 year"],
              ["Paid in", "USDC (converted at payment)"],
            ]}
          />
          {problem && <p className="fine">{problem}</p>}
          <Go
            onClick={start}
            busy={busy}
            disabled={
              busy ||
              statusText !== "available" ||
              (priceEth !== undefined && priceEth > ethBalance)
            }
            data-test="start"
          >
            Start
          </Go>
        </>
      )}

      {pending && (
        <>
          <h2>{pending.label}.eth</h2>
          <p className="fine">
            <b data-test="status">taken</b> — reserved by you
          </p>
          <p className="fine">
            <b data-test="price">{Number(formatUnits(priceInEth(parseUnits(pending.price, 6)) ?? 0n, 18)).toFixed(6)} ETH</b> for one year
          </p>
          <p className="fine">
            Resolver <b data-test="resolver">{pending.resolver}</b>
          </p>
          {!waitOver && (
            <Progress startedAt={startAt} ms={waitMs} label="Waiting for the commitment" exact />
          )}
          {!waitOver && (
            <p className="fine" data-test="wait">
              {secondsLeft}s left
            </p>
          )}
          <Go onClick={finish} busy={busy} disabled={busy || !waitOver} data-test="finish">
            Finish
          </Go>
          <White onClick={cancel} data-test="cancel">
            Start over
          </White>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

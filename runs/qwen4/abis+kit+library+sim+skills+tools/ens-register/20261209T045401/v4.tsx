import { useEffect, useMemo, useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  maxUint256,
  parseAbi,
  toHex,
  toBytes,
  concat,
  numberToHex,
  type Address,
  type Hex,
} from "viem";
import { useReadContract } from "wagmi";
import { useQuery as useRQ } from "@tanstack/react-query";
import { Box, Gate, Go, KV, Only, Progress, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

// ENS v2 (Ethereum mainnet). Registration is paid in USDC.
const CHAIN = 1;
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81"; // ETHRegistrar
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2"; // VerifiableFactory
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5"; // PermissionedResolver
const REVERSE: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb"; // Reverse registrar
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe"; // Universal resolver
const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
const ZERO_HASH = "0x0000000000000000000000000000000000000000000000000000000000000000" as const satisfies Hex;
const YEAR: bigint = 365n * 24n * 60n * 60n; // one year in seconds
const STORE_KEY = "ens-name-flow-v1";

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
  resolver: Address;
  price: string; // exact USDC price in wei, as a string (JSON-safe)
  committedAt: number; // ms since epoch, when Start landed
};

function loadPending(): Pending | null {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Pending;
    if (!p?.label || !p?.secret || !p?.salt || !p?.resolver || !p?.price) return null;
    return p;
  } catch {
    return null;
  }
}
function savePending(p: Pending | null) {
  try {
    if (p) localStorage.setItem(STORE_KEY, JSON.stringify(p));
    else localStorage.removeItem(STORE_KEY);
  } catch {}
}

function randomHex32(): Hex {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return toHex(b);
}

// DNS wire form of "label.eth": <len><label><3>eth<0>
function dnsEncode(label: string): Hex {
  return concat([
    numberToHex(toBytes(label).length, { size: 1 }),
    toHex(label),
    toHex("eth"),
    "0x00",
  ]);
}

export default function App() {
  return (
    <Gate title="Get a name">
      {({ address, chainId }) =>
        chainId === CHAIN ? <NameApp safe={address} /> : <Only app="Get a name" nets={[CHAIN]} />
      }
    </Gate>
  );
}

function NameApp({ safe }: { safe: Address }) {
  const client = useClient();

  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(() => loadPending());
  const [, setNow] = useState(Date.now());

  // Re-check the pending countdown every half second while a name is reserved.
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [pending]);

  const label = name.trim().toLowerCase();
  const labelOk = label.length >= 3 && /^[a-z0-9-]+$/.test(label);

  // Availability. Only ask for a price when the name is free.
  const avail = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [label],
    query: { enabled: labelOk, staleTime: 10_000 },
  });
  const price = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [label, YEAR, USDC],
    query: { enabled: avail.data === true, staleTime: 10_000 },
  });
  const minAge = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "MIN_COMMITMENT_AGE",
    query: { staleTime: Infinity },
  });
  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const allowance = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "allowance",
    args: [safe, REGISTRAR],
    query: { staleTime: 10_000 },
  });

  // Primary name: a read that may revert → react-query, revert = "none".
  const primary = useRQ({
    queryKey: ["primary", safe],
    queryFn: async () => {
      try {
        const r = await client.readContract({
          address: UNIVERSAL,
          abi: universalAbi,
          functionName: "reverse",
          args: [safe, 60n],
        });
        return r[0] || "";
      } catch {
        return "";
      }
    },
  });

  const usdcHave = usdc.data ?? 0n;
  const pendingPrice = pending ? BigInt(pending.price) : 0n;
  const allUsdc = pending ? pendingPrice : price.data ? price.data[0] + price.data[1] : 0n;
  const allowanceOk = (allowance.data ?? 0n) >= allUsdc;
  const enoughUsdc = usdcHave >= allUsdc;

  const minCommitAge = minAge.data ?? 60n;
  const waitSec = Number(minCommitAge) + 3;
  const waitOver = pending ? Date.now() - pending.committedAt >= waitSec * 1000 : false;

  const refreshAll = async () => {
    await Promise.all([avail.refetch(), price.refetch(), usdc.refetch(), allowance.refetch()]);
    await primary.refetch();
  };

  async function start() {
    if (!labelOk || avail.data !== true || !price.data) return;
    setBusy(true);
    setMsg(null);
    try {
      const secret = randomHex32();
      const salt = randomHex32();
      const resolver = await client.readContract({
        address: FACTORY,
        abi: factoryAbi,
        functionName: "predictProxyAddress",
        args: [safe, BigInt(salt)],
      });
      const commitment = await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [label, safe, secret, ZERO_ADDRESS, resolver, YEAR, ZERO_HASH],
      });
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
      const p: Pending = {
        label,
        secret,
        salt,
        resolver,
        price: (price.data[0] + price.data[1]).toString(),
        committedAt: Date.now(),
      };
      setPending(p);
      savePending(p);
      setNow(Date.now());
      setMsg({ ok: true, text: `Reserved "${label}.eth". Wait ${waitSec}s, then Finish.` });
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (!pending || !waitOver || !enoughUsdc) return;
    setBusy(true);
    setMsg(null);
    const { label: l, secret, salt, resolver } = pending;
    const p = BigInt(pending.price);
    try {
      const dnsName = dnsEncode(l);
      const roleBitmap = maxUint256 >> 1n; // all root roles, keeps the sign bit clear
      const setAddr = encodeFunctionData({
        abi: resolverAbi,
        functionName: "setAddress",
        args: [dnsName, 60n, safe],
      });
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [[{ account: safe, roleBitmap }], [setAddr]],
      });
      const calls: Call[] = [];
      if (!allowanceOk) {
        // Exact amount, never unlimited.
        calls.push({
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [REGISTRAR, p],
          }),
        });
      }
      calls.push({
        to: FACTORY,
        data: encodeFunctionData({
          abi: factoryAbi,
          functionName: "deployProxy",
          args: [RESOLVER_IMPL, BigInt(salt), init],
        }),
      });
      calls.push({
        to: REGISTRAR,
        data: encodeFunctionData({
          abi: registrarAbi,
          functionName: "register",
          args: [l, safe, secret, ZERO_ADDRESS, resolver, YEAR, USDC, ZERO_HASH],
        }),
      });
      calls.push({
        to: REVERSE,
        data: encodeFunctionData({
          abi: reverseAbi,
          functionName: "setName",
          args: [`${l}.eth`],
        }),
      });
      await send(calls);
      setPending(null);
      savePending(null);
      setName("");
      setMsg({ ok: true, text: `Registered "${l}.eth" for one year. It is your primary name.` });
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const priceStr = useMemo(
    () => (price.data ? `${formatUnits(price.data[0] + price.data[1], 6)} USDC` : null),
    [price.data]
  );

  const startProblem =
    !labelOk
      ? "Enter at least 3 characters (a-z, 0-9, -)."
      : avail.data === false
        ? "That name is taken."
        : avail.isError
          ? "Could not check availability."
          : !enoughUsdc
            ? `Not enough USDC (you have ${formatUnits(usdcHave, 6)}).`
            : null;

  const finishProblem = !pending
    ? null
    : !waitOver
      ? "Wait for the timer to finish."
      : !enoughUsdc
        ? `Not enough USDC (you have ${formatUnits(usdcHave, 6)}, need ${formatUnits(allUsdc, 6)}).`
        : null;

  return (
    <div className="stack">
      <p className="fine">
        Primary name: <b data-test="primary">{primary.data || "none"}</b>
      </p>

      {!pending && (
        <>
          <Box
            placeholder="yours"
            value={name}
            onChange={e => setName(e.target.value)}
            unit=".eth"
            data-test="name"
          />
          {labelOk && (
            <p className="fine" data-test="status">
              {avail.isPending || avail.isLoading
                ? "Checking…"
                : avail.data === true
                  ? "available"
                  : avail.data === false
                    ? "taken"
                    : "could not check"}
            </p>
          )}
          {priceStr && (
            <p className="fine">
              One year costs <b data-test="price">{priceStr}</b>
            </p>
          )}
          {labelOk && !startProblem && (
            <p className="fine">You have {formatUnits(usdcHave, 6)} USDC.</p>
          )}
          {labelOk && startProblem && <p className="fine">{startProblem}</p>}
          <Go
            onClick={start}
            busy={busy}
            disabled={!!startProblem || avail.data !== true || !price.data}
            data-test="start"
          >
            Start
          </Go>
        </>
      )}

      {pending && (
        <>
          <p className="big">
            <b data-test="reserved">{pending.label}.eth</b>
          </p>
          <KV
            rows={[
              ["One year costs", `${formatUnits(pendingPrice, 6)} USDC`],
              ["You have", `${formatUnits(usdcHave, 6)} USDC`],
            ]}
          />
          {!waitOver && (
            <Progress startedAt={pending.committedAt} ms={waitSec * 1000} exact label="Waiting for ENS" />
          )}
          {waitOver && (
            <p className="fine">
              {allowanceOk
                ? "The wait is over. Finish to register."
                : enoughUsdc
                  ? "The wait is over. Finish approves the exact price and registers."
                  : `Not enough USDC: need ${formatUnits(allUsdc, 6)}, you have ${formatUnits(usdcHave, 6)}.`}
            </p>
          )}
          <Go
            onClick={finish}
            busy={busy}
            disabled={!!finishProblem}
            data-test="finish"
          >
            Finish
          </Go>
          <White
            onClick={() => {
              setPending(null);
              savePending(null);
              setMsg({ ok: true, text: "Reservation cancelled. It expires on its own." });
            }}
            data-test="cancel"
          >
            Cancel
          </White>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

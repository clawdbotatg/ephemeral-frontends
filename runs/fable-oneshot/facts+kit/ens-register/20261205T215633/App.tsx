import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  concat,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  hexToBigInt,
  numberToHex,
  parseAbi,
  toBytes,
  toHex,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
} from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Progress, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // Ethereum, 6 decimals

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

const DURATION = 365n * 24n * 60n * 60n;

type Msg = { ok: boolean; text?: string } | null;
type Pending = { label: string; secret: Hex; salt: string; resolver: Address; landedAt: number };

function loadPending(key: string): Pending | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const p = JSON.parse(raw) as Pending;
    if (!p.label || !p.secret || !p.salt || !p.resolver || !p.landedAt) return null;
    return p;
  } catch {
    return null;
  }
}

function random32(): Hex {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

export default function App() {
  return (
    <Gate title="Get a .eth name">
      {({ address, chainId }) => (chainId === 1 ? <Main safe={address} /> : <Only app="Get a .eth name" nets={[1]} />)}
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();
  const key = `ens-register:${safe.toLowerCase()}`;
  const [pending, setPending] = useState<Pending | null>(() => loadPending(key));
  const [name, setName] = useState(() => loadPending(key)?.label ?? "");
  const [busy, setBusy] = useState<"start" | "finish" | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [now, setNow] = useState(() => Date.now());

  const typed = name.trim().toLowerCase().replace(/\.eth$/, "");
  const label = pending ? pending.label : typed;
  const valid = [...label].length >= 3 && !/[\s.]/.test(label);

  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const minAge = useReadContract({ address: REGISTRAR, abi: registrarAbi, functionName: "MIN_COMMITMENT_AGE" });
  const avail = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "isAvailable",
    args: [label],
    query: { enabled: valid },
  });
  const isFree = valid && avail.data === true;
  const priceQ = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [label, DURATION, USDC],
    query: { enabled: isFree },
  });
  const primary = useQuery({
    queryKey: ["ens-primary", safe],
    queryFn: async () => {
      if (!client) throw new Error("No wallet.");
      try {
        const r = await client.readContract({ address: UNIVERSAL, abi: universalAbi, functionName: "reverse", args: [safe, 60n] });
        return r[0];
      } catch {
        return "";
      }
    },
  });

  const price = isFree && priceQ.data ? priceQ.data[0] + priceQ.data[1] : undefined;
  const haveUsdc = usdc.data ?? 0n;
  const waitMs = (Number(minAge.data ?? 60n) + 3) * 1000;
  const readyAt = pending ? pending.landedAt + waitMs : 0;
  const waiting = !!pending && now < readyAt;

  useEffect(() => {
    if (!pending) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [pending]);

  const status = !valid ? "" : avail.data === true ? "available" : avail.data === false ? "taken" : "";

  const startProblem = pending
    ? "Already started."
    : !valid
      ? "Names are 3 characters or more."
      : avail.data === undefined
        ? "Checking the name."
        : !isFree
          ? "That name is taken."
          : price === undefined
            ? "Loading the price."
            : haveUsdc < price
              ? "Not enough USDC."
              : null;

  async function refresh() {
    await Promise.all([usdc.refetch(), primary.refetch(), valid ? avail.refetch() : Promise.resolve(), isFree ? priceQ.refetch() : Promise.resolve()]);
  }

  async function start() {
    if (startProblem) return;
    setBusy("start");
    setMsg(null);
    try {
      if (!client) throw new Error("No wallet.");
      const secret = random32();
      const salt = hexToBigInt(random32());
      const resolver = await client.readContract({ address: FACTORY, abi: factoryAbi, functionName: "predictProxyAddress", args: [safe, salt] });
      const commitment = await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [label, safe, secret, zeroAddress, resolver, DURATION, zeroHash],
      });
      await send([{ to: REGISTRAR, data: encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }) }]);
      const p: Pending = { label, secret, salt: salt.toString(), resolver, landedAt: Date.now() };
      localStorage.setItem(key, JSON.stringify(p));
      setNow(Date.now());
      setPending(p);
      setMsg({ ok: true, text: `Reserved ${label}.eth. Wait, then Finish.` });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      await refresh();
      setBusy(null);
    }
  }

  async function finish() {
    if (!pending || waiting) return;
    setBusy("finish");
    setMsg(null);
    try {
      if (!client) throw new Error("No wallet.");
      const l = pending.label;
      const free = await client.readContract({ address: REGISTRAR, abi: registrarAbi, functionName: "isAvailable", args: [l] });
      if (!free) throw new Error(`${l}.eth is taken.`);
      const [base, premium] = await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "getRegisterPrice",
        args: [l, DURATION, USDC],
      });
      const cost = base + premium;
      const bal = await client.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
      if (bal < cost) throw new Error("Not enough USDC.");

      const salt = BigInt(pending.salt);
      const labelBytes = toBytes(l);
      const dnsName = concat([numberToHex(labelBytes.length, { size: 1 }), toHex(l), "0x03", toHex("eth"), "0x00"]);
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [
          [{ account: safe, roleBitmap: BigInt("0x" + "1".repeat(64)) }],
          [encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dnsName, 60n, safe] })],
        ],
      });
      const calls: Call[] = [
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REGISTRAR, cost] }) },
        { to: FACTORY, data: encodeFunctionData({ abi: factoryAbi, functionName: "deployProxy", args: [RESOLVER_IMPL, salt, init] }) },
        {
          to: REGISTRAR,
          data: encodeFunctionData({
            abi: registrarAbi,
            functionName: "register",
            args: [l, safe, pending.secret, zeroAddress, pending.resolver, DURATION, USDC, zeroHash],
          }),
        },
        { to: REVERSE, data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [`${l}.eth`] }) },
      ];
      await send(calls);
      localStorage.removeItem(key);
      setPending(null);
      setMsg({ ok: true, text: `${l}.eth is yours.` });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      await refresh();
      setBusy(null);
    }
  }

  function startOver() {
    localStorage.removeItem(key);
    setPending(null);
    setMsg(null);
  }

  return (
    <div className="stack">
      <p className="fine">
        Primary name <b data-test="primary">{primary.data ? primary.data : "none"}</b>
      </p>
      <Box
        placeholder="name"
        unit=".eth"
        value={pending ? pending.label : name}
        onChange={e => {
          if (!pending) setName(e.target.value);
        }}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        data-test="name"
      />
      <p className="fine">
        <b data-test="status">{status}</b>
        {label !== "" && !valid && "Names are 3 characters or more, no dots or spaces."}
        {valid && avail.data === undefined && "Checking…"}
      </p>
      <p className="fine">
        One year <b data-test="price">{price !== undefined ? `${formatUnits(price, 6)} USDC` : "—"}</b>
      </p>
      {!pending && isFree && price !== undefined && haveUsdc < price && (
        <p className="fine">Not enough USDC. You have {formatUnits(haveUsdc, 6)}.</p>
      )}
      <Go onClick={start} busy={busy === "start"} disabled={!!startProblem || busy !== null} data-test="start">
        Start
      </Go>
      {pending && waiting && <Progress startedAt={pending.landedAt} ms={waitMs} exact label="Waiting for ENS" />}
      <Go onClick={finish} busy={busy === "finish"} disabled={!pending || waiting || busy !== null} data-test="finish">
        Finish
      </Go>
      {pending && busy === null && <White onClick={startOver}>Start over</White>}
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

import { useEffect, useState } from "react";
import { concat, encodeFunctionData, erc20Abi, formatUnits, numberToHex, parseAbi, stringToBytes, toHex, zeroAddress, zeroHash, type Address, type Hex } from "viem";
import { normalize } from "viem/ens";
import { useQuery } from "@tanstack/react-query";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Only, Progress, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

// ENS v2 on Ethereum. Paid in USDC.
const REGISTRAR: Address = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81";
const FACTORY: Address = "0x77510ba162dfeA3d8989E3f0928a691B345730D2";
const RESOLVER_IMPL: Address = "0x565b0F456a04Ac9b48758190e90030623Cff57C5";
const REVERSE_REGISTRAR: Address = "0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb";
const UNIVERSAL: Address = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // 6 decimals
const YEAR = 365n * 24n * 60n * 60n;
const ALL_ROLES = BigInt("0x" + "1".repeat(64));
const MARGIN_MS = 3000; // the block that registers must be past the wait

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
const universalAbi = parseAbi(["function reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)"]);

/** A name between Start and Finish. Kept so a reload does not lose the secret. */
type Pending = { label: string; secret: Hex; salt: string; resolver: Address; at: number };
const key = (safe: Address) => `ens-register.pending.${safe.toLowerCase()}`;
function load(safe: Address): Pending | null {
  try {
    const raw = localStorage.getItem(key(safe));
    return raw ? (JSON.parse(raw) as Pending) : null;
  } catch {
    return null;
  }
}
function store(safe: Address, p: Pending | null) {
  try {
    if (p) localStorage.setItem(key(safe), JSON.stringify(p));
    else localStorage.removeItem(key(safe));
  } catch {}
}

/** "Alice.eth" → "alice". Throws a short message when it can't be a name. */
function toLabel(input: string): string {
  const s = input.trim().replace(/\.eth$/i, "");
  if (!s) return "";
  if (s.includes(".")) throw new Error("Use one word, no dots.");
  let label: string;
  try {
    label = normalize(s);
  } catch {
    throw new Error("That name has characters ENS does not allow.");
  }
  if ([...label].length < 3) throw new Error("Names need 3 or more characters.");
  return label;
}

/** DNS wire form of "label.eth". */
function dnsName(label: string): Hex {
  const l = stringToBytes(label);
  return concat([numberToHex(l.length, { size: 1 }), toHex(l), "0x03", toHex("eth"), "0x00"]);
}

export default function App() {
  return <Gate title="ENS">{({ address, chainId }) => (chainId === 1 ? <Ens safe={address} /> : <Only app="ENS" nets={[1]} />)}</Gate>;
}

function Ens({ safe }: { safe: Address }) {
  const client = useClient();
  const [pending, setPending] = useState<Pending | null>(() => load(safe));
  const [input, setInput] = useState("");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState<"start" | "finish" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const t = setTimeout(() => setTyped(input), 300);
    return () => clearTimeout(t);
  }, [input]);
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [pending]);

  let label = "";
  let bad = "";
  try {
    label = toLabel(typed);
  } catch (e) {
    bad = (e as Error).message;
  }

  const avail = useReadContract({ address: REGISTRAR, abi: registrarAbi, functionName: "isAvailable", args: [label], query: { enabled: !!label } });
  const cost = useReadContract({
    address: REGISTRAR,
    abi: registrarAbi,
    functionName: "getRegisterPrice",
    args: [label, YEAR, USDC],
    query: { enabled: !!label && avail.data === true },
  });
  const usdc = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const minAge = useReadContract({ address: REGISTRAR, abi: registrarAbi, functionName: "MIN_COMMITMENT_AGE" });
  const primary = useQuery({
    queryKey: ["ens-primary", safe],
    queryFn: async () => {
      try {
        const [name] = await client.readContract({ address: UNIVERSAL, abi: universalAbi, functionName: "reverse", args: [safe, 60n] });
        return name || null;
      } catch {
        return null; // it reverts when the wallet has no primary name
      }
    },
  });

  const price = cost.data ? cost.data[0] + cost.data[1] : undefined;
  const have = usdc.data;
  const settled = input === typed; // what is shown is what was typed
  const problem = !label
    ? "Type a name."
    : !settled || avail.data === undefined
      ? "Checking…"
      : !avail.data
        ? "That name is taken."
        : price === undefined || have === undefined
          ? "Checking…"
          : have < price
            ? "Not enough USDC."
            : null;

  async function start() {
    setBusy("start");
    setMsg(null);
    try {
      const secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
      const salt = BigInt(toHex(crypto.getRandomValues(new Uint8Array(32))));
      const resolver = await client.readContract({ address: FACTORY, abi: factoryAbi, functionName: "predictProxyAddress", args: [safe, salt] });
      const commitment = await client.readContract({
        address: REGISTRAR,
        abi: registrarAbi,
        functionName: "makeCommitment",
        args: [label, safe, secret, zeroAddress, resolver, YEAR, zeroHash],
      });
      await send([{ to: REGISTRAR, data: encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }) }]);
      const p: Pending = { label, secret, salt: salt.toString(), resolver, at: Date.now() };
      store(safe, p);
      setNow(Date.now());
      setPending(p);
      setMsg({ ok: true, text: `${label}.eth is reserved. Finish when the wait is over.` });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function finish(p: Pending) {
    setBusy("finish");
    setMsg(null);
    try {
      const [[base, premium], bal] = await Promise.all([
        client.readContract({ address: REGISTRAR, abi: registrarAbi, functionName: "getRegisterPrice", args: [p.label, YEAR, USDC] }),
        client.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
      ]);
      const total = base + premium;
      if (bal < total) throw new Error(`Not enough USDC. You need ${formatUnits(total, 6)}.`);
      const init = encodeFunctionData({
        abi: resolverAbi,
        functionName: "initialize",
        args: [[{ account: safe, roleBitmap: ALL_ROLES }], [encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dnsName(p.label), 60n, safe] })]],
      });
      const calls: Call[] = [
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [REGISTRAR, total] }) },
        { to: FACTORY, data: encodeFunctionData({ abi: factoryAbi, functionName: "deployProxy", args: [RESOLVER_IMPL, BigInt(p.salt), init] }) },
        {
          to: REGISTRAR,
          data: encodeFunctionData({ abi: registrarAbi, functionName: "register", args: [p.label, safe, p.secret, zeroAddress, p.resolver, YEAR, USDC, zeroHash] }),
        },
        { to: REVERSE_REGISTRAR, data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [`${p.label}.eth`] }) },
      ];
      await send(calls);
      store(safe, null);
      setPending(null);
      setInput("");
      setTyped("");
      setMsg({ ok: true, text: `${p.label}.eth is yours, and it is this wallet's primary name.` });
      await Promise.all([primary.refetch(), usdc.refetch(), avail.refetch(), cost.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  function startOver() {
    store(safe, null);
    setPending(null);
    setMsg(null);
  }

  const waitMs = minAge.data !== undefined ? Number(minAge.data) * 1000 + MARGIN_MS : undefined;
  const ready = !!pending && waitMs !== undefined && now >= pending.at + waitMs;

  return (
    <div className="stack">
      <p className="fine">
        Primary name: <b data-test="primary">{primary.isLoading ? "" : (primary.data ?? "none")}</b>
      </p>
      {pending ? (
        <>
          <p className="big">{pending.label}.eth</p>
          {ready ? (
            <p className="fine">Ready. Finish pays, registers it for one year and makes it your primary name.</p>
          ) : waitMs !== undefined ? (
            <Progress startedAt={pending.at} ms={waitMs} exact label="Reserved. ENS makes you wait" />
          ) : (
            <p className="fine">Checking…</p>
          )}
          <Go onClick={() => finish(pending)} busy={busy === "finish"} disabled={!ready} data-test="finish">
            Finish
          </Go>
          <White onClick={startOver} disabled={!!busy}>
            Start over
          </White>
        </>
      ) : (
        <>
          <Box
            placeholder="Type a name"
            unit=".eth"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={input}
            onChange={e => setInput(e.target.value)}
            disabled={!!busy}
            data-test="name"
          />
          {bad && <p className="err">{bad}</p>}
          <p data-test="status">{!label || avail.data === undefined ? "" : avail.data ? "available" : "taken"}</p>
          <KV
            rows={[
              ["One year", <span data-test="price">{price !== undefined ? `${formatUnits(price, 6)} USDC` : ""}</span>],
              ["You have", have !== undefined ? `${formatUnits(have, 6)} USDC` : "…"],
            ]}
          />
          {label && problem && problem !== "Checking…" && avail.data !== false && <p className="fine">{problem}</p>}
          <Go onClick={start} busy={busy === "start"} disabled={!!problem} data-test="start">
            Start
          </Go>
          <p className="fine">Two signatures, about a minute apart. Paid in USDC.</p>
        </>
      )}
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

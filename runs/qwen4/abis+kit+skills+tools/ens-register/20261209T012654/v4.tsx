import { useEffect, useState } from "react";
import {
  encodeFunctionData,
  encodePacked,
  formatUnits,
  keccak256,
  type Address,
  type Hex,
} from "viem";
import { useBalance, useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Progress, Result } from "./ui";
import { errText, send } from "./tx";

/* Verified with live reads before use:
   - ETHRegistrarController at the documented mainnet address (abi + reads).
   - DefaultReverseRegistrar via controller.defaultReverseRegistrar().
   - Chainlink ETH/USD feed via the price oracle's usdOracle(); 8 decimals.
   - ENS PublicResolver (abi confirmed; addr() answers on mainnet).
   register() is payable: the one-year fee is base + premium in wei. */
const CONTROLLER = "0x59E16fcCd424Cc24e280Be16E11Bcd56fb0CE547" as Address;
const REVERSE = "0x283F227c4Bd38ecE252C4Ae7ECE650B0e913f1f9" as Address;
const ETH_FEED = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419" as Address;
const RESOLVER = "0x231b0Ee14048e9dCcD1d247744d114a4EB5E8E63" as Address; // ENS PublicResolver, mainnet
const ZERO_HASH = "0x0000000000000000000000000000000000000000000000000000000000000000" as Hex; // no referrer
const YEAR = 31_536_000n; // one year in seconds
const MIN_AGE = 60; // controller.minCommitmentAge(), read on chain
const WAIT_MS = MIN_AGE * 1000;
const GAS_RESERVE = 2000000000000000n; // 0.002 ETH kept back for gas

type Price = { base: bigint; premium: bigint };

const controllerAbi = [
  { type: "function", name: "available", stateMutability: "view", inputs: [{ name: "label", type: "string" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "commit", stateMutability: "nonpayable", inputs: [{ name: "commitment", type: "bytes32" }], outputs: [] },
  { type: "function", name: "rentPrice", stateMutability: "view", inputs: [{ name: "label", type: "string" }, { name: "duration", type: "uint256" }], outputs: [{ name: "price", type: "tuple", components: [{ name: "base", type: "uint256" }, { name: "premium", type: "uint256" }] }] },
  { type: "function", name: "register", stateMutability: "payable", inputs: [{ name: "registration", type: "tuple", components: [{ name: "label", type: "string" }, { name: "owner", type: "address" }, { name: "duration", type: "uint256" }, { name: "secret", type: "bytes32" }, { name: "resolver", type: "address" }, { name: "data", type: "bytes[]" }, { name: "reverseRecord", type: "uint8" }, { name: "referrer", type: "bytes32" }] }], outputs: [] },
] as const;
const reverseAbi = [
  { type: "function", name: "nameForAddr", stateMutability: "view", inputs: [{ name: "addr", type: "address" }], outputs: [{ name: "name", type: "string" }] },
  { type: "function", name: "setName", stateMutability: "nonpayable", inputs: [{ name: "name", type: "string" }], outputs: [] },
] as const;
const feedAbi = [
  { type: "function", name: "latestRoundData", stateMutability: "view", inputs: [], outputs: [{ name: "roundId", type: "uint80" }, { name: "answer", type: "int256" }, { name: "startedAt", type: "uint256" }, { name: "updatedAt", type: "uint256" }, { name: "answeredInRound", type: "uint80" }] },
] as const;

const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const randomSecret = (): Hex =>
  `0x${Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;

type Pending = { label: string; secret: string; at: number };
const loadPending = (): Pending | null => {
  try {
    const p = JSON.parse(localStorage.getItem("ens-pending") || "null") as Pending | null;
    return p && typeof p.at === "number" && typeof p.secret === "string" ? p : null;
  } catch {
    return null;
  }
};

export default function App() {
  return (
    <Gate title="Get an .eth name">
      {({ address, chainId }) =>
        chainId === 1 ? <Main safe={address} /> : <Only app="Get an .eth name" nets={[1]} />
      }
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const [raw, setRaw] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const label = raw.trim().toLowerCase();
  const validLabel = /^[a-z0-9-]{3,}$/.test(label);

  /* every read on the page */
  const avail = useReadContract({
    address: CONTROLLER, abi: controllerAbi, functionName: "available", args: [label],
    query: { enabled: validLabel, refetchInterval: 30_000 },
  });
  const price = useReadContract({
    address: CONTROLLER, abi: controllerAbi, functionName: "rentPrice", args: [label, YEAR],
    query: { enabled: validLabel, refetchInterval: 60_000 },
  });
  const ethBal = useBalance({ address: safe });
  const feed = useReadContract({ address: ETH_FEED, abi: feedAbi, functionName: "latestRoundData" });
  const primary = useReadContract({ address: REVERSE, abi: reverseAbi, functionName: "nameForAddr", args: [safe] });

  const refetchAll = () => {
    void avail.refetch();
    void price.refetch();
    void ethBal.refetch();
    void feed.refetch();
    void primary.refetch();
  };

  useEffect(() => { setPending(loadPending()); }, [safe]);
  useEffect(() => {
    if (!pending) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [pending]);

  /* exact amount math: bigint in, 18-decimal string out. No floats on chain. */
  const priceData = price.data as Price | undefined;
  const totalWei = priceData ? priceData.base + priceData.premium : null;
  const ethStr = totalWei !== null ? formatUnits(totalWei, 18) : null;
  const ethNum = ethStr !== null ? Number(ethStr) : null; // display only

  const ethPrice = feed.data && feed.data[1] > 0n ? Number(formatUnits(feed.data[1], 8)) : null;
  const priceUsd = ethNum !== null && ethPrice !== null ? ethNum * ethPrice : null; // fiat context, display only

  const haveEth = ethBal.data?.value ?? 0n;

  const ageSec = pending ? Math.floor((now - pending.at) / 1000) : null;
  const canFinish = ageSec !== null && ageSec >= MIN_AGE;

  let startProblem: string | null = null;
  if (raw.trim() && !validLabel) startProblem = "Use 3–63 lowercase letters, digits or dashes.";
  else if (avail.data === false) startProblem = "That name is taken.";
  else if (validLabel && totalWei === null) startProblem = "No price yet for this name.";
  else if (validLabel && totalWei !== null && haveEth < totalWei + GAS_RESERVE)
    startProblem = `One year costs ${ethStr ?? "?"} ETH — you have ${formatUnits(haveEth, 6)}.`;
  const startDisabled = !!startProblem || avail.data === undefined || busy;

  async function start() {
    setBusy(true);
    setMsg(null);
    try {
      const secret = randomSecret();
      const commitment = keccak256(
        encodePacked(
          ["string", "address", "uint256", "bytes32", "address", "bytes[]", "uint8", "bytes32"],
          [label, safe, YEAR, secret, RESOLVER, [] as Hex[], 1 as const, ZERO_HASH],
        ),
      );
      await send([
        { to: CONTROLLER, data: encodeFunctionData({ abi: controllerAbi, functionName: "commit", args: [commitment] }) },
      ]);
      const at = Date.now();
      localStorage.setItem("ens-pending", JSON.stringify({ label, secret, at }));
      setPending({ label, secret, at });
      setNow(at);
      setMsg({ ok: true, text: `${label}.eth reserved. ENS needs ${MIN_AGE} seconds before it can be registered.` });
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (!pending || totalWei === null || !canFinish || pending.label !== label) return;
    setBusy(true);
    setMsg(null);
    try {
      const secret = pending.secret as Hex;
      const registration = { label, owner: safe, duration: YEAR, secret, resolver: RESOLVER, data: [] as Hex[], reverseRecord: 1 as const, referrer: ZERO_HASH };
      // ONE request to the wallet: pay the exact price, and make the name the wallet's primary.
      await send([
        { to: CONTROLLER, data: encodeFunctionData({ abi: controllerAbi, functionName: "register", args: [registration] }), value: totalWei },
        { to: REVERSE, data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [`${label}.eth`] }) },
      ]);
      localStorage.removeItem("ens-pending");
      setPending(null);
      setRaw("");
      setMsg({ ok: true, text: `${label}.eth is yours for one year, pointed at your wallet and set as primary.` });
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const primaryName = primary.data && primary.data.length > 0 ? primary.data : "none";

  return (
    <div className="stack">
      <p className="fine">
        Wallet's primary name: <b data-test="primary">{primaryName}</b>
      </p>
      <p className="fine">
        <b data-test="eth-balance">{formatUnits(haveEth, 4)} ETH</b>
        {ethPrice !== null && ` (${usd(haveEth === 0n ? 0 : Number(formatUnits(haveEth, 18)) * ethPrice)})`}
      </p>
      {ethPrice === null && <p className="fine">ETH price unavailable.</p>}

      <Box placeholder="alice" value={raw} onChange={(e) => setRaw(e.target.value)} data-test="name" />

      {raw.trim() !== "" && validLabel && (
        <p>
          <b data-test="status">
            {avail.data === undefined ? "checking…" : avail.data ? "available" : "taken"}
          </b>
          {" · one year: "}
          <b data-test="price">{ethStr !== null ? `${ethStr} ETH` : "…"}</b>
          {priceUsd !== null && ` (${usd(priceUsd)})`}
        </p>
      )}
      {startProblem && <p className="fine">{startProblem}</p>}

      {pending ? (
        <>
          {!canFinish && (
            <Progress startedAt={pending.at} ms={WAIT_MS} label="Commitment cooling down" exact />
          )}
          <Go
            onClick={finish}
            busy={busy}
            disabled={!canFinish || label !== pending.label}
            data-test="finish"
          >
            Finish
          </Go>
          {label !== pending.label && (
            <p className="fine">Type “{pending.label}” again to finish that reservation.</p>
          )}
        </>
      ) : (
        <Go onClick={start} busy={busy} disabled={startDisabled} data-test="start">
          Start
        </Go>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

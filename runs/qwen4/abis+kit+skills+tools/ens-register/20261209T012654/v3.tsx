import { useEffect, useState } from "react";
import {
  encodeFunctionData,
  encodePacked,
  erc20Abi,
  formatUnits,
  keccak256,
  parseUnits,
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
   - Base native USDC, 6 decimals (holds the year's fee for the wallet).
   Registration is on Ethereum mainnet, so the wallet must be on chain 1. */
const CONTROLLER = "0x59E16fcCd424Cc24e280Be16E11Bcd56fb0CE547" as Address;
const REVERSE = "0x283F227c4Bd38ecE252C4Ae7ECE650B0e913f1f9" as Address;
const ETH_FEED = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419" as Address;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address;
const ZERO_ADDR = "0x0000000000000000000000000000000000000000" as Address;
const ZERO_HASH = "0x0000000000000000000000000000000000000000000000000000000000000000" as Hex;
const YEAR = 31_536_000n; // one year in seconds
const MIN_AGE = 60; // controller.minCommitmentAge(), read on chain
const WAIT_MS = MIN_AGE * 1000;

type Price = { base: bigint; premium: bigint };

const controllerAbi = [
  { type: "function", name: "available", stateMutability: "view", inputs: [{ name: "label", type: "string" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "commit", stateMutability: "nonpayable", inputs: [{ name: "commitment", type: "bytes32" }], outputs: [] },
  { type: "function", name: "rentPrice", stateMutability: "view", inputs: [{ name: "label", type: "string" }, { name: "duration", type: "uint256" }], outputs: [{ name: "price", type: "tuple", components: [{ name: "base", type: "uint256" }, { name: "premium", type: "uint256" }] }] },
  { type: "function", name: "register", stateMutability: "payable", inputs: [{ name: "registration", type: "tuple", components: [{ name: "label", type: "string" }, { name: "owner", type: "address" }, { name: "duration", type: "uint256" }, { name: "secret", type: "bytes32" }, { name: "resolver", type: "address" }, { name: "data", type: "bytes[]" }, { name: "reverseRecord", type: "uint8" }, { name: "referrer", type: "bytes32" }] }], outputs: [] },
  { type: "function", name: "recoverFunds", stateMutability: "nonpayable", inputs: [{ name: "_token", type: "address" }, { name: "_to", type: "address" }, { name: "_amount", type: "uint256" }], outputs: [] },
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
  const usdBal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const ethBal = useBalance({ address: safe });
  const feed = useReadContract({ address: ETH_FEED, abi: feedAbi, functionName: "latestRoundData" });
  const primary = useReadContract({ address: REVERSE, abi: reverseAbi, functionName: "nameForAddr", args: [safe] });

  const refetchAll = () => {
    void avail.refetch();
    void price.refetch();
    void usdBal.refetch();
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

  /* exact amount math: bigint in, 6-decimal string out. No floats go on chain. */
  const priceData = price.data as Price | undefined;
  const usdStr = priceData ? formatUnits(priceData.base + priceData.premium, 6) : null;
  const usdBig = usdStr !== null ? parseUnits(usdStr, 6) : null;
  const usdNum = usdStr !== null ? Number(usdStr) : null; // display only

  const ethPrice = feed.data && feed.data[1] > 0n ? Number(formatUnits(feed.data[1], 8)) : null;
  const usdNow = usdNum !== null && ethPrice !== null ? usdNum * ethPrice : null; // fiat context, display only

  const haveUsd = usdBal.data ?? 0n;
  const haveEth = ethBal.data?.value ?? 0n;

  const ageSec = pending ? Math.floor((now - pending.at) / 1000) : null;
  const canFinish = ageSec !== null && ageSec >= MIN_AGE;

  let startProblem: string | null = null;
  if (raw.trim() && !validLabel) startProblem = "Use 3–63 lowercase letters, digits or dashes.";
  else if (avail.data === false) startProblem = "That name is taken.";
  else if (validLabel && usdBig === null) startProblem = "No price yet for this name.";
  else if (validLabel && usdBig !== null && haveUsd < usdBig) startProblem = `Finish needs ${usdStr ?? "?"} USDC — you have ${formatUnits(haveUsd, 6)}.`;
  else if (validLabel && haveEth < 200000000000000n) startProblem = "Add a little ETH to your wallet for gas.";
  const startDisabled = !!startProblem || avail.data === undefined || busy;

  async function start() {
    setBusy(true);
    setMsg(null);
    try {
      const secret = randomSecret();
      const commitment = keccak256(
        encodePacked(
          ["string", "address", "uint256", "bytes32", "address", "bytes[]", "uint8", "bytes32"],
          [label, safe, YEAR, secret, ZERO_ADDR, [] as Hex[], 1 as const, ZERO_HASH],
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
    if (!pending || !usdBig || !canFinish || pending.label !== label) return;
    setBusy(true);
    setMsg(null);
    try {
      const secret = pending.secret as Hex;
      const registration = { label, owner: safe, duration: YEAR, secret, resolver: ZERO_ADDR, data: [] as Hex[], reverseRecord: 1 as const, referrer: ZERO_HASH };
      // ONE request to the wallet: approve the exact price, pay it, sweep any
      // leftover back, and make the name the wallet's primary.
      await send([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [CONTROLLER, usdBig] }) },
        { to: CONTROLLER, data: encodeFunctionData({ abi: controllerAbi, functionName: "register", args: [registration] }) },
        { to: CONTROLLER, data: encodeFunctionData({ abi: controllerAbi, functionName: "recoverFunds", args: [USDC, safe, 0n] }) },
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
        {ethPrice !== null && ` (${usd(ethPrice)})`}
        {" · "}
        <b data-test="usdc-balance">{formatUnits(haveUsd, 6)} USDC</b>
      </p>
      {ethPrice === null && <p className="fine">ETH price unavailable.</p>}

      <Box placeholder="alice" value={raw} onChange={(e) => setRaw(e.target.value)} data-test="name" />

      {raw.trim() !== "" && validLabel && (
        <p>
          <b data-test="status">
            {avail.data === undefined ? "checking…" : avail.data ? "available" : "taken"}
          </b>
          {" · one year: "}
          <b data-test="price">{usdStr !== null ? `${usdStr} USDC` : "…"}</b>
          {usdNow !== null && ` (${usd(usdNow)})`}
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

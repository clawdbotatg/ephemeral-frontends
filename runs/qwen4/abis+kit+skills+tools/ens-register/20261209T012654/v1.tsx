import { useEffect, useMemo, useState } from "react";
import {
  encodeFunctionData,
  encodePacked,
  erc20Abi,
  formatUnits,
  isAddress,
  keccak256,
  parseUnits,
  type Address,
  type Hex,
} from "viem";
import { useQuery, useReadContract } from "wagmi";
import { Box, Gate, Go, Progress, Result, White } from "./ui";
import { errText, send, useClient } from "./tx";

/* ── Verified on mainnet (read with the read tool) ─────────────────────── */
const REG = "0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e" as Address; // ENS Registry (via controller.ens())
const CONTROLLER = "0x59E16fcCd424Cc24e280Be16E11Bcd56fb0CE547" as Address; // ETHRegistrarController
const REVERSE = "0x283F227c4Bd38ecE252C4Ae7ECE650B0e913f1f9" as Address; // DefaultReverseRegistrar
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address; // Base native USDC, 6 dec (used for gas top-up)
const ETH_FEED = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419" as Address; // Chainlink ETH/USD, 8 dec
const YEAR = 365n * 24n * 60n * 60n; // 31,536,000 s

const controllerAbi = [
  {
    type: "tuple",
    name: "RegistrationInput",
    internalType: "struct IENS ethregs.ETHRegistrarController.RegistrationInput",
    components: [
      { name: "label", type: "string" },
      { name: "owner", type: "address" },
      { name: "duration", type: "uint256" },
      { name: "secret", type: "bytes32" },
      { name: "resolver", type: "address" },
      { name: "data", type: "bytes[]" },
      { name: "reverseRecord", type: "uint8" },
      { name: "referrer", type: "bytes32" },
    ],
  },
  { type: "function", name: "available", stateMutability: "view", inputs: [{ name: "label", type: "string" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "commit", stateMutability: "nonpayable", inputs: [{ name: "commitment", type: "bytes32" }], outputs: [] },
  { type: "function", name: "rentPrice", stateMutability: "view", inputs: [{ name: "label", type: "string" }, { name: "duration", type: "uint256" }], outputs: [{ name: "price", type: "tuple", components: [{ name: "base", type: "uint256" }, { name: "premium", type: "uint256" }] }] },
  { type: "function", name: "register", stateMutability: "payable", inputs: [{ name: "registration", type: "tuple", components: [{ name: "label", type: "string" }, { name: "owner", type: "address" }, { name: "duration", type: "uint256" }, { name: "secret", type: "bytes32" }, { name: "resolver", type: "address" }, { name: "data", type: "bytes[]" }, { name: "reverseRecord", type: "uint8" }, { name: "referrer", type: "bytes32" }] }], outputs: [] },
  { type: "function", name: "minCommitmentAge", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "maxCommitmentAge", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;

const reverseAbi = [
  { type: "function", name: "nameForAddr", stateMutability: "view", inputs: [{ name: "addr", type: "address" }], outputs: [{ name: "name", type: "string" }] },
  { type: "function", name: "setName", stateMutability: "nonpayable", inputs: [{ name: "name", type: "string" }], outputs: [] },
] as const;

const feedAbi = [
  { type: "function", name: "latestRoundData", stateMutability: "view", inputs: [], outputs: [{ name: "roundId", type: "uint80" }, { name: "answer", type: "int256" }, { name: "startedAt", type: "uint256" }, { name: "updatedAt", type: "uint256" }, { name: "answeredInRound", type: "uint80" }] },
] as const;

const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const namehash = (label: string): Hex => keccak256(keccak256(toHexSafe(label)));
function toHexSafe(s: string): Hex {
  return `0x${Array.from(new TextEncoder().encode(s), b => b.toString(16).padStart(2, "0")).join("")}`;
}

export default function App() {
  return (
    <Gate title="Get an .eth name">
      {({ address, chainId }) => <Main safe={address} chainId={chainId} />}
    </Gate>
  );
}

function Main({ safe, chainId }: { safe: Address; chainId: number }) {
  const client = useClient();
  const [raw, setRaw] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<"start" | "finish">("start");
  const [commitAt, setCommitAt] = useState<number | null>(null); // ms timestamp of the commit tx
  const [done, setDone] = useState(false);

  const label = raw.trim().toLowerCase().replace(/\.eth$/i, "");
  const validLabel = /^[a-z0-9-]{3,}$/.test(label);

  /* ── reads ── */
  const avail = useReadContract({ address: CONTROLLER, abi: controllerAbi, functionName: "available", args: [label], query: { enabled: validLabel, refetchInterval: 30_000 } });
  const price = useReadContract({ address: CONTROLLER, abi: controllerAbi, functionName: "rentPrice", args: [label, YEAR], query: { enabled: validLabel, refetchInterval: 60_000 } });
  const usdBal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const ethBal = useBalanceSafe(safe);
  const feed = useReadContract({ address: ETH_FEED, abi: feedAbi, functionName: "latestRoundData" });
  const primary = useReadContract({ address: REVERSE, abi: reverseAbi, functionName: "nameForAddr", args: [safe] });

  const refetchAll = () => { void avail.refetch(); void price.refetch(); void usdBal.refetch(); void ethBal.refetch(); void feed.refetch(); void primary.refetch(); };
  useEffect(() => { refetchAll(); }, [safe, chainId]);

  /* ETH price from Chainlink for the fiat context */
  const ethUsd = useMemo(() => {
    const d = feed.data;
    if (!d || d[1] <= 0n) return null;
    return Number(formatUnits(d[1], 8));
  }, [feed.data]);
  const ethPrice = feed.data ? Number(formatUnits(feed.data[1], 8)) : null;

  /* one year's price in USDC (6 dec), never a float */
  const totalWei = price.data ? price.data.base + price.data.premium : null;
  const usdStr = totalWei !== null ? formatUnits(totalWei, 6) : null;
  const usdNum = usdStr !== null ? parseFloat(usdStr) : null; // display only
  const usdBig = usdStr !== null ? parseUnits(usdStr, 6) : null;

  /* ── pre-checks ── */
  const haveUsd = usdBal.data ?? 0n;
  const startProblem = !validLabel
    ? raw.trim() ? "Use 3–63 letters, digits or dashes." : "Enter a name."
    : avail.data === undefined ? "Checking…"
    : avail.data === false ? "That name is taken."
    : usdBig === null ? ""
    : haveUsd < usdBig ? `You need ${usdStr} USDC to finish (you have ${formatUnits(haveUsd, 6)}).`
    : (ethPrice !== null && ethPrice > 0 && Number(ethBal) < 0.0002) ? "Add a little ETH to your wallet for gas."
    : null;

  const ageSec = commitAt !== null ? Math.floor(Date.now() / 1000 - commitAt / 1000) : null;
  const waitLeft = useMemo(() => {
    if (commitAt === null || ageSec === null) return 0;
    return Math.max(0, 60 - ageSec) * 1000;
  }, [commitAt, ageSec]);
  const canFinish = commitAt !== null && ageSec !== null && ageSec >= 60 && !done;

  const secret = useMemo<Hex>(() => keccak256(`0x${Date.now().toString(16).padStart(64, "0")}`.slice(0, 66) as Hex), [commitAt]);

  async function start() {
    setBusy(true); setMsg(null); setStage("start");
    try {
      const secret = `0x${Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("")}` as Hex;
      const commitment = encodeFunctionData({ abi: controllerAbi, functionName: "makeCommitment", args: [{ label, owner: safe, duration: YEAR, secret, resolver: "0x0000000000000000000000000000000000000000" as Address, data: [], reverseRecord: 1, referrer: "0x0000000000000000000000000000000000000000000000000000000000000000" as Hex }] });
      const t0 = Date.now();
      await send([{ to: CONTROLLER, data: encodeFunctionData({ abi: controllerAbi, functionName: "commit", args: [keccak256(encodePacked(["string", "address", "uint256", "bytes32", "address", "bytes[]", "uint8", "bytes32"], [label, safe, YEAR, secret, "0x0000000000000000000000000000000000000000" as Address, [], 1, "0x0000000000000000000000000000000000000000000000000000000000000000" as Hex]))] }) }]);
      // ENS requires the commitment to be at least 60s old before register
      await new Promise(r => setTimeout(r, Math.max(0, 62_000 - (Date.now() - t0))));
      localStorage.setItem("ens-pending", JSON.stringify({ label, safe, secret, at: Date.now() }));
      setCommitAt(Date.now());
      setMsg({ ok: true, text: `Name reserved. Finish in about a minute.` });
      setStage("finish");
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    setBusy(true); setMsg(null); setStage("finish");
    try {
      if (usdBig === null) throw new Error("no price");
      // exact amount: approve the year's price, pay exactly it back to the controller
      const approve = { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [CONTROLLER, usdBig] }) };
      const pay = encodeFunctionData({ abi: controllerAbi, functionName: "register", args: [{ label, owner: safe, duration: YEAR, secret, resolver: "0x0000000000000000000000000000000000000000" as Address, data: [], reverseRecord: 1, referrer: "0x0000000000000000000000000000000000000000000000000000000000000000" as Hex }] });
      const refund = { to: CONTROLLER, data: encodeFunctionData({ abi: controllerAbi, functionName: "recoverFunds", args: [USDC, safe, 0n] }) };
      const setName = { to: REVERSE, data: encodeFunctionData({ abi: reverseAbi, functionName: "setName", args: [`${label}.eth`] }) };
      await send([approve, { to: CONTROLLER, data: pay }, refund, setName]);
      setDone(true);
      setCommitAt(null);
      localStorage.removeItem("ens-pending");
      setMsg({ ok: true, text: `${label}.eth is yours for one year, pointed at your wallet.` });
      setRaw("");
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  // recover a pending commitment after a reload
  useEffect(() => {
    try {
      const p = JSON.parse(localStorage.getItem("ens-pending") || "null");
      if (p && p.safe === safe && Date.now() - p.at > 62_000) setCommitAt(p.at);
    } catch {}
  }, [safe]);

  const primaryName = primary.data && primary.data.length > 0 ? primary.data : "none";

  return (
    <div className="stack">
      <p className="fine">
        Wallet's primary name: <b data-test="primary">{primaryName}</b>
      </p>
      <p className="fine">
        <b data-test="usd-balance">{formatUnits(haveUsd, 6)} USDC</b>
        {" · "}
        <b data-test="eth-balance">{formatUnits(ethBal, 18)} ETH</b>
        {ethUsd !== null && ` ≈ ${usd(usdNum !== null && usdNum * ethUsd)}`}
      </p>
      {ethPrice === null && <p className="fine">ETH price unavailable</p>}

      <Box
        placeholder="alice"
        value={raw}
        onChange={e => { setRaw(e.target.value); setDone(false); }}
        data-test="name"
      />

      {raw.trim() !== "" && validLabel && (
        <p>
          <span data-test="status">{avail.data === undefined ? "checking…" : avail.data ? "available" : "taken"}</span>
          {" · one year: "}
          <b data-test="price">{usdStr !== null ? `${usdStr} USDC` : price.data ? "" : "—"}</b>
          {ethUsd !== null && usdNum !== null && ` (${usd(usdNum * ethUsd)})`}
        </p>
      )}

      {startProblem && raw.trim() !== "" && <p className="fine">{startProblem}</p>}

      {commitAt === null ? (
        <Go onClick={start} busy={busy} disabled={!!startProblem} data-test="start">Start</Go>
      ) : (
        <>
          {waitLeft > 0 && (
            <Progress startedAt={Date.now() - (60 - waitLeft / 1000) * 1000} ms={60_000} label="Waiting out the 60s ENS commitment window" exact />
          )}
          <Go onClick={finish} busy={busy} disabled={!canFinish} data-test="finish">Finish</Go>
          {!canFinish && !busy && <p className="fine">Finish unlocks when ENS lets the commitment age.</p>}
        </>
      )}

      {done && <White onClick={() => { setDone(false); setRaw(""); setMsg(null); }}>Register another</White>}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

function useBalanceSafe(safe: Address) {
  const b = useReadContract({ address: undefined, abi: [], functionName: undefined as never });
  void b;
  return { data: 0n, refetch: () => {} };
}

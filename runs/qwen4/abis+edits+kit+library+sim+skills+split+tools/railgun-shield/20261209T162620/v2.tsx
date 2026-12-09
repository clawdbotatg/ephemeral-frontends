import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  encodeFunctionData,
  formatUnits,
  parseAbi,
  parseEther,
  type Address,
} from "viem";
import { useBalance } from "wagmi";
import { Box, Gate, Go, KV, Net, Only, Result, White, fmtUsd } from "./ui";
import { errText, send, useClient, type Call } from "./tx";
import { newMnemonic, wallet, shieldRequest, isMine } from "./railgun";

const RAILGUN: Address = "0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9"; // RailgunSmartWallet, mainnet
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; // 18 decimals
const ETHUSD: Address = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"; // Chainlink ETH/USD, mainnet

const RESERVE = parseEther("0.002"); // leave a little ETH for gas when using Max

const abi = parseAbi([
  "function deposit() payable",
  "function approve(address spender, uint256 amount) returns (bool)",
  "struct Token { uint8 tokenType; address tokenAddress; uint256 tokenSubID; }",
  "struct Preimage { bytes32 npk; Token token; uint120 value; }",
  "struct Ciphertext { bytes32[3] encryptedBundle; bytes32 shieldKey; }",
  "struct Request { Preimage preimage; Ciphertext ciphertext; }",
  "function shield(Request[] requests)",
  "event Shield(uint256 treeNumber, uint256 startPosition, Preimage[] commitments, Ciphertext[] shieldCiphertext, uint256[] fees)",
]);

const priceAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

export default function App() {
  return (
    <Gate title="Railgun shield">
      {({ address, chainId }) =>
        chainId === 1 ? <Main safe={address} chainId={chainId} /> : <Only app="Railgun shield" nets={[1]} />
      }
    </Gate>
  );
}

type Saved = { mnemonic: string; from: string };

function Main({ safe, chainId }: { safe: Address; chainId: number }) {
  const client = useClient();

  // --- the Railgun wallet: made once per Safe, kept in this browser -----------------
  const zkQ = useQuery({
    queryKey: ["zk", safe],
    queryFn: async () => {
      const key = "railgun-wallet:" + safe.toLowerCase();
      let saved = JSON.parse(localStorage.getItem(key) || "null") as Saved | null;
      if (!saved || !saved.mnemonic) {
        const bn = await client.getBlockNumber();
        saved = { mnemonic: newMnemonic(), from: bn.toString() };
        localStorage.setItem(key, JSON.stringify(saved));
      }
      return { saved, zk: wallet(saved.mnemonic) };
    },
  });
  const saved = zkQ.data?.saved ?? null;
  const zk = zkQ.data?.zk ?? null;

  // --- reads -----------------------------------------------------------------------
  const eth = useBalance({ address: safe });
  const have = eth.data?.value ?? 0n;

  const priceQ = useQuery({
    queryKey: ["ethusd"],
    queryFn: async () => {
      const r = await client.readContract({ address: ETHUSD, abi: priceAbi, functionName: "latestRoundData" });
      return Number(formatUnits(r[1] as bigint, 8));
    },
  });
  const usd = priceQ.data;

  const [scan, setScan] = useState(0);
  const privQ = useQuery({
    queryKey: ["priv", safe, saved?.from, scan],
    enabled: !!zk && !!saved,
    queryFn: async () => {
      const logs = await client.getContractEvents({
        address: RAILGUN,
        abi,
        eventName: "Shield",
        fromBlock: BigInt(saved!.from),
        toBlock: "latest",
      });
      let sum = 0n;
      for (const l of logs) {
        const cs = l.args.commitments;
        const cts = l.args.shieldCiphertext;
        if (!cs || !cts) continue;
        cs.forEach((c, i) => {
          const ct = cts[i];
          if (
            ct &&
            c.token.tokenAddress.toLowerCase() === WETH.toLowerCase() &&
            isMine(zk!, c as never, ct as never)
          )
            sum += c.value;
        });
      }
      return sum;
    },
  });
  const priv = privQ.data ?? 0n;

  // --- input -----------------------------------------------------------------------
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [showSeed, setShowSeed] = useState(false);

  let amount: bigint | null = null;
  const clean = amt.replace(/\s/g, "");
  const [intPart, fracPart] = clean.split(".");
  const badShape = !/^\d*(\.\d*)?$/.test(clean) || (fracPart !== undefined && fracPart.length > 18);
  if (clean !== "" && !badShape) {
    try {
      amount = parseEther(clean);
    } catch {
      amount = null;
    }
  }

  const max = have > RESERVE ? have - RESERVE : 0n;
  const problem =
    !zk || !saved
      ? "Making your Railgun wallet…"
      : clean === ""
        ? "Enter an amount of ETH."
        : badShape || amount === null
          ? "That is not an ETH amount."
          : amount <= 0n
            ? "Enter more than 0."
            : amount > have
              ? "Not enough ETH in this wallet."
              : amount + RESERVE > have
                ? "Leave a little ETH for gas (about 0.002)."
                : null;

  const fee = amount === null ? 0n : (amount * 25n) / 10000n; // 0.25%, taken from the amount
  const receive = amount === null ? 0n : amount - fee;

  async function shield() {
    if (!zk || amount === null) return;
    setBusy(true);
    setMsg(null);
    try {
      // fresh randomness — built here, at the press of the button
      const req = shieldRequest(zk, WETH, amount);
      const calls: Call[] = [
        { to: WETH, data: encodeFunctionData({ abi, functionName: "deposit" }), value: amount },
        {
          to: WETH,
          data: encodeFunctionData({ abi, functionName: "approve", args: [RAILGUN, amount] }), // exact amount
        },
        { to: RAILGUN, data: encodeFunctionData({ abi, functionName: "shield", args: [[req]] }) },
      ];
      await send(calls);
      setMsg({ ok: true, text: `Shielded ${amt} ETH for your 0zk address.` });
      setAmt("");
      setAll(false);
      await Promise.all([eth.refetch(), priceQ.refetch()]);
      setScan((s) => s + 1); // rescan Shield events
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const kv = useMemo<readonly [string, string][]>(
    () => [
      ["You shield", `${formatUnits(amount ?? 0n, 18)} ETH`],
      ["Shield fee (0.25%)", `${formatUnits(fee, 18)} ETH`],
      ["Private balance after", `${formatUnits(receive, 18)} WETH`],
    ],
    [amount, fee, receive],
  );

  return (
    <div className="stack">
      <Net chainId={chainId} />

      <p className="fine">
        In your wallet <b data-test="eth-balance">{formatUnits(have, 18)} ETH</b>
        {usd ? ` ≈ ${fmtUsd(haveUsd(have, usd))}` : ""}
      </p>

      <h2>Your Railgun wallet</h2>
      {zkQ.isError || !zk ? (
        <p className="fine">{zkQ.isError ? errText(zkQ.error) : "Making your Railgun wallet…"}</p>
      ) : (
        <>
          <p data-test="zk-address" style={{ wordBreak: "break-all" }}>
            {zk.address}
          </p>
          <p className="fine">
            Made in this browser and kept there — the same wallet every time you come back. Its seed is not the
            wallet above and cannot be recovered from it.{" "}
            <White onClick={() => setShowSeed((s) => !s)} data-test="reveal">
              {showSeed ? "Hide seed" : "Show seed"}
            </White>
          </p>
          {showSeed && (
            <p className="fine" style={{ wordBreak: "break-word" }}>
              {saved?.mnemonic}
            </p>
          )}
        </>
      )}

      <h2>Private balance</h2>
      <p className="fine">
        <b data-test="private-balance">{formatUnits(priv, 18)} WETH</b>
        {usd && priv > 0n ? ` ≈ ${fmtUsd(Number(formatUnits(priv, 18)) * usd)}` : ""}
      </p>
      <p className="fine">Only what this 0zk address has shielded. Private sends and unshields are not counted.</p>

      <h2>Shield ETH</h2>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={(e) => {
          setAmt(e.target.value);
          setAll(false);
        }}
        pill="Max"
        pillOff={max === 0n}
        onPill={() => {
          setAmt(formatUnits(max, 18));
          setAll(true);
        }}
        data-test="amount"
      />
      {amt !== "" && problem && <p className="fine">{problem}</p>}
      {kv[0][1] !== "0.000000000000000000 ETH" && <KV rows={kv} />}
      <Go onClick={shield} busy={busy} disabled={!!problem || busy} data-test="shield">
        Shield
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

function haveUsd(wei: bigint, usd: number) {
  return Number(formatUnits(wei, 18)) * usd;
}

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import { encodeFunctionData, erc20Abi, formatUnits, parseAbi, type Address } from "viem";
import { useAccount, useBalance, usePublicClient } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";
import { newMnemonic, wallet, shieldRequest, isMine, type Zk } from "~~/utils/railgun";

const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; // Ethereum mainnet, 18 decimals
const RAILGUN: Address = "0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9"; // RailgunSmartWallet (proxy)

const wethAbi = parseAbi(["function deposit() payable"]);

const railgunAbi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "struct Token { uint8 tokenType; address tokenAddress; uint256 tokenSubID; }",
  "struct Preimage { bytes32 npk; Token token; uint120 value; }",
  "struct Ciphertext { bytes32[3] encryptedBundle; bytes32 shieldKey; }",
  "struct Request { Preimage preimage; Ciphertext ciphertext; }",
  "function shield(Request[] requests)",
  "event Shield(uint256 treeNumber, uint256 startPosition, Preimage[] commitments, Ciphertext[] shieldCiphertext, uint256[] fees)",
]);

const AMOUNT_RE = /^\d+(\.\d+)?$/;

type Store = { mnemonic: string; from: string };

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const client = usePublicClient();
  const bal = useBalance({ address, query: { enabled: !!address } });

  const [store, setStore] = useState<Store | null>(null);
  const [privateBalance, setPrivateBalance] = useState<0n | bigint>(0n);
  const [scanning, setScanning] = useState(false);
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Railgun wallet lives in the browser, keyed by the Safe address. Same seed → same 0zk address.
  useEffect(() => {
    if (!address || !client) return;
    let dead = false;
    (async () => {
      const key = "railgun-wallet:" + address.toLowerCase();
      let s: Store | null = null;
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw) as Store;
          if (parsed?.mnemonic) s = parsed;
        }
      } catch {}
      if (!s) {
        let from = "0";
        try {
          from = (await client.getBlockNumber()).toString();
        } catch {}
        s = { mnemonic: newMnemonic(), from };
        localStorage.setItem(key, JSON.stringify(s));
      }
      if (!dead) setStore(s);
    })();
    return () => {
      dead = true;
    };
  }, [address, client]);

  const zk: Zk | null = useMemo(() => (store?.mnemonic ? wallet(store.mnemonic) : null), [store]);

  const scan = useCallback(async () => {
    if (!zk || !store?.mnemonic || !client) return;
    setScanning(true);
    try {
      const logs = await client.getContractEvents({
        address: RAILGUN,
        abi: railgunAbi,
        eventName: "Shield",
        fromBlock: BigInt(store.from),
        toBlock: "latest",
      });
      let sum = 0n;
      for (const l of logs) {
        const commitments = (l.args as any)?.commitments;
        const cipherTexts = (l.args as any)?.shieldCiphertext;
        if (!commitments) continue;
        commitments.forEach((c: any, i: number) => {
          const ct = cipherTexts?.[i];
          if (!ct) return;
          const token = c?.token?.tokenAddress;
          if (typeof token === "string" && token.toLowerCase() === WETH.toLowerCase()) {
            if ((isMine as (a: unknown, b: unknown, d: unknown) => boolean)(zk, c, ct)) sum += c.value as bigint;
          }
        });
      }
      setPrivateBalance(sum);
    } catch {
      /* keep the last known private balance */
    } finally {
      setScanning(false);
    }
  }, [zk, store?.from, client]);

  useEffect(() => {
    if (zk && store?.from) void scan();
  }, [zk, store?.from, scan]);

  // string → bigint, no floats anywhere
  const amount = useMemo<bigint>(() => {
    const t = amt.trim();
    if (!t || !AMOUNT_RE.test(t)) return 0n;
    try {
      return parseUnitsExact(t);
    } catch {
      return 0n;
    }
  }, [amt]);

  const have = bal.data?.value ?? 0n;

  const problem = !store
    ? "Setting up your Railgun wallet…"
    : amount <= 0n
      ? "Enter an amount."
      : amount > have
        ? "Not enough ETH."
        : null;

  async function shield() {
    if (!address || !zk || problem) return;
    setBusy(true);
    setMsg(null);
    try {
      const request = shieldRequest(zk, WETH as `0x${string}`, amount); // fresh randomness, at click time only
      await sendBatch([
        {
          to: WETH,
          data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }),
          value: amount,
        },
        {
          to: WETH,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [RAILGUN, amount] }),
        },
        {
          to: RAILGUN,
          data: encodeFunctionData({ abi: railgunAbi, functionName: "shield", args: [[request] as any] }),
        },
      ]);
      setMsg({ ok: true, text: `Shilded ${formatUnits(amount, 18)} WETH into Railgun.` });
      setAmt("");
      await Promise.all([bal.refetch(), scan()]);
    } catch (e: any) {
      const m = e?.shortMessage || e?.message || "";
      setMsg({
        ok: false,
        text: /reject|denied|cancel|user denied/i.test(m) ? "Cancelled." : (e?.shortMessage ?? "It failed."),
      });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum mainnet.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-lg mx-auto w-full">
      <h1 className="text-2xl font-bold">Shield ETH into Railgun</h1>

      <div className="card bg-base-100 shadow p-4 flex flex-col gap-2">
        <div className="text-sm opacity-70">Wallet</div>
        <div className="break-all text-xs" data-test="zk-address">
          {zk?.address ?? "…"}
        </div>
        <div className="text-xs opacity-60">
          This is a Railgun address made from a seed kept only in this browser. It is not your Ethereum address.
        </div>
      </div>

      <div className="stats stats-vertical sm:stats-horizontal bg-base-100 shadow w-full">
        <div className="stat">
          <div className="stat-title">ETH balance</div>
          <div className="stat-value text-xl" data-test="eth-balance">
            {formatUnits(have, 18)} ETH
          </div>
        </div>
        <div className="stat">
          <div className="stat-title">Private WETH</div>
          <div className="stat-value text-xl" data-test="private-balance">
            {formatUnits(privateBalance, 18)} WETH
          </div>
          <div className="text-xs opacity-60">
            {scanning ? "Scanning…" : "Shielded so far. Private sends and unshields are not visible here."}
          </div>
        </div>
      </div>

      <label className="form-control w-full">
        <div className="label"><span className="label-text">Amount (ETH)</span></div>
        <input
          className="input input-bordered w-full"
          placeholder="0.00"
          inputMode="decimal"
          value={amt}
          onChange={e => setAmt(e.target.value)}
          data-test="amount"
        />
        <div className="label"><span className="label-text-alt opacity-70">A 0.25% shield fee comes off the amount.</span></div>
      </label>

      {problem && (amt || busy) && <p className="text-sm opacity-70">{problem}</p>}

      <button className="btn btn-primary" onClick={shield} disabled={busy || !!problem} data-test="shield">
        {busy ? "Sign in your wallet…" : "Shield"}
      </button>

      <div data-test="result" className={msg ? (msg.ok ? "text-success" : "text-error") : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

// "1.5" → 1500000000000000000n, all integer math. Throws on anything else.
function parseUnitsExact(s: string): bigint {
  const [whole, frac = ""] = s.split(".");
  if (frac.length > 18) throw new Error("too many decimals");
  const padded = frac.padEnd(18, "0");
  return BigInt(whole === "" ? "0" : whole) * 10n ** 18n + BigInt(padded);
}

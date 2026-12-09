"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { NextPage } from "next";
import {
  type Address,
  encodeFunctionData,
  formatEther,
  parseAbi,
  parseEther,
} from "viem";
import { useAccount, useBalance, usePublicClient } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";
import { isMine, newMnemonic, shieldRequest, wallet } from "~~/utils/railgun";

const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; // Ethereum mainnet, 18 dec
const RAILGUN: Address = "0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9"; // RailgunSmartWallet proxy

const wethAbi = parseAbi([
  "function deposit() payable",
  "function approve(address spender, uint256 amount) returns (bool)",
]);

const railgunAbi = parseAbi([
  "struct Token { uint8 tokenType; address tokenAddress; uint256 tokenSubID; }",
  "struct Preimage { bytes32 npk; Token token; uint120 value; }",
  "struct Ciphertext { bytes32[3] encryptedBundle; bytes32 shieldKey; }",
  "struct Request { Preimage preimage; Ciphertext ciphertext; }",
  "function shield(Request[] requests)",
  "event Shield(uint256 treeNumber, uint256 startPosition, Preimage[] commitments, Ciphertext[] shieldCiphertext, uint256[] fees)",
]);

type Saved = { mnemonic: string; from: string };

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const client = usePublicClient();

  const [saved, setSaved] = useState<Saved | null>(null);
  const [showSeed, setShowSeed] = useState(false);
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const bal = useBalance({ address, query: { enabled: !!address } });

  // Create (once) the Railgun wallet for this Safe, kept in localStorage.
  useEffect(() => {
    if (!address || !client) return;
    let cancelled = false;
    const key = "railgun-wallet:" + address.toLowerCase();
    (async () => {
      let s: Saved | null = null;
      try {
        const raw = localStorage.getItem(key);
        if (raw) s = JSON.parse(raw) as Saved;
      } catch {
        s = null;
      }
      if (!s?.mnemonic) {
        let from = "0";
        try {
          from = (await client.getBlockNumber()).toString();
        } catch {}
        s = { mnemonic: newMnemonic(), from };
        localStorage.setItem(key, JSON.stringify(s));
      }
      if (!cancelled) setSaved(s);
    })();
    return () => {
      cancelled = true;
    };
  }, [address, client]);

  const zk = useMemo(
    () => (saved?.mnemonic ? wallet(saved.mnemonic) : null),
    [saved?.mnemonic],
  );

  // Scan Shield events from the block the wallet was made at.
  const logs = useQuery({
    queryKey: ["railgun-shield-logs", RAILGUN, saved?.from, zk?.address ?? ""],
    queryFn: async () => {
      const res = await client!.getContractEvents({
        address: RAILGUN,
        abi: railgunAbi,
        eventName: "Shield",
        fromBlock: BigInt(saved!.from),
        toBlock: "latest",
      });
      return res as unknown as {
        args: {
          commitments?: { token: { tokenAddress: string }; value: bigint }[];
          shieldCiphertext?: unknown[];
        }[];
      }[];
    },
    enabled: !!client && !!saved?.from && !!zk,
  });

  const privateBalance = useMemo(() => {
    if (!logs.data || !zk) return 0n;
    let sum = 0n;
    for (const l of logs.data) {
      const cs = l.args.commitments;
      const cts = l.args.shieldCiphertext;
      if (!cs) continue;
      cs.forEach((c, i) => {
        const ct = cts?.[i] as never;
        if (!ct) return;
        if (c.token.tokenAddress.toLowerCase() === WETH.toLowerCase() &&
          isMine(zk, c as never, ct)) {
          sum += c.value;
        }
      });
    }
    return sum;
  }, [logs.data, zk]);

  const have = bal.data?.value ?? 0n;

  let amount = 0n;
  const clean = amt.trim();
  if (/^\d+(\.\d+)?$/.test(clean)) {
    try {
      amount = parseEther(clean);
    } catch {
      amount = 0n;
    }
  }

  const problem =
    !zk
      ? "Setting up your Railgun wallet…"
      : clean === ""
        ? "Enter an amount."
        : !/^\d+(\.\d+)?$/.test(clean)
          ? "Use a number like 0.1."
          : amount <= 0n
            ? "Enter an amount above zero."
            : amount > have
              ? "Not enough ETH."
              : null;

  async function shield() {
    if (!zk || problem) return;
    setBusy(true);
    setMsg(null);
    try {
      await sendBatch([
        {
          to: WETH,
          data: encodeFunctionData({ abi: wethAbi, functionName: "deposit" }),
          value: amount,
        },
        {
          to: WETH,
          data: encodeFunctionData({
            abi: wethAbi,
            functionName: "approve",
            args: [RAILGUN, amount],
          }),
        },
        {
          to: RAILGUN,
          data: encodeFunctionData({
            abi: railgunAbi,
            functionName: "shield",
            args: [[shieldRequest(zk, WETH, amount)]],
          }),
        },
      ]);
      setMsg({
        ok: true,
        text: `Shielded ${formatEther(amount)} ETH. About 0.25% is a shield fee, so roughly ${formatEther(
          (amount * 9975n) / 10000n,
        )} WETH is now private.`,
      });
      setAmt("");
      await Promise.all([bal.refetch(), logs.refetch()]);
    } catch (e: unknown) {
      const m = (e as Error)?.message ?? "";
      setMsg({
        ok: false,
        text: /reject|denied|cancel/i.test(m)
          ? "Cancelled."
          : ((e as { shortMessage?: string })?.shortMessage ?? "Shielding failed."),
      });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1)
    return <p className="p-4">This app works on Ethereum mainnet.</p>;

  return (
    <div className="flex flex-col gap-4 p-4 max-w-md mx-auto w-full">
      <div className="card bg-base-100 shadow p-4 flex flex-col gap-2">
        <div>
          Wallet (Safe): <span className="font-mono text-xs break-all">{address}</span>
        </div>
        <p>
          ETH balance: <b data-test="eth-balance">{formatEther(have)} ETH</b>
        </p>
      </div>

      <div className="card bg-base-100 shadow p-4 flex flex-col gap-2">
        <p className="text-sm opacity-70">Your Railgun address</p>
        <p data-test="zk-address" className="font-mono text-xs break-all">
          {zk?.address ?? "Creating your Railgun wallet…"}
        </p>
        {saved && (
          <div className="flex flex-col gap-1">
            <button className="btn btn-xs btn-ghost" onClick={() => setShowSeed(v => !v)}>
              {showSeed ? "Hide" : "Show"} recovery phrase
            </button>
            {showSeed && (
              <p className="font-mono text-xs break-all opacity-80">{saved.mnemonic}</p>
            )}
            <p className="text-xs opacity-60">
              Keep this phrase safe — it is the only way to reach this private wallet.
            </p>
          </div>
        )}
      </div>

      <div className="card bg-base-100 shadow p-4 flex flex-col gap-3">
        <label className="text-sm opacity-70" htmlFor="amount">
          Amount to shield (ETH)
        </label>
        <input
          id="amount"
          className="input input-bordered w-full"
          placeholder="0.0"
          inputMode="decimal"
          value={amt}
          onChange={e => setAmt(e.target.value)}
          data-test="amount"
        />
        <p className="text-sm">
          Private WETH balance: <b data-test="private-balance">{formatEther(privateBalance)} WETH</b>
        </p>
        {clean && problem && !busy && <p className="text-sm text-error">{problem}</p>}
        <button
          className="btn btn-primary"
          onClick={shield}
          disabled={busy || !!problem}
          data-test="shield"
        >
          {busy ? (
            <>
              <span className="loading loading-spinner loading-xs" /> Sign in your wallet…
            </>
          ) : (
            "Shield"
          )}
        </button>
        {logs.isError && !busy && (
          <p className="text-sm opacity-70">Could not read shield events yet.</p>
        )}
        <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
          {msg?.text}
        </div>
        <p className="text-xs opacity-60">
          Shielding wraps ETH to WETH and sends it to Railgun in one signed batch. Shielded
          amounts are shown as shielded total; private sends and unshielding are not counted here.
        </p>
      </div>
    </div>
  );
};

export default Home;

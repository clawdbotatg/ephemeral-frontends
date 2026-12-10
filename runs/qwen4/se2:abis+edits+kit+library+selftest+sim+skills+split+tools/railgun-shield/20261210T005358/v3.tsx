"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import { encodeFunctionData, formatEther, type Address, parseAbi, parseEther } from "viem";
import { useAccount, useBalance, usePublicClient } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";
import { newMnemonic, wallet, shieldRequest, isMine } from "~~/utils/railgun";

const RAILGUN: Address = "0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";

const railgunAbi = parseAbi([
  "function deposit() payable",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function shield(((bytes32 npk, (uint8 tokenType, address tokenAddress, uint256 tokenSubID) token, uint120 value) preimage, (bytes32[3] encryptedBundle, bytes32 shieldKey) ciphertext)[] _shieldRequests)",
  "event Shield(uint256 treeNumber, uint256 startPosition, ((bytes32 npk, (uint8 tokenType, address tokenAddress, uint256 tokenSubID) token, uint120 value)[] commitments, (bytes32[3] encryptedBundle, bytes32 shieldKey)[] shieldCiphertext, uint256[] fees)",
]);

type Store = { mnemonic: string; from: string };

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const client = usePublicClient();
  const ethBal = useBalance({ address });

  const [store, setStore] = useState<Store | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [privateWeth, setPrivateWeth] = useState<0n | bigint>(0n);
  const [scanning, setScanning] = useState(false);

  // Make (or find) the Railgun wallet for this Safe. Same seed after a reload.
  useEffect(() => {
    if (!address || !client) return;
    let cancelled = false;
    (async () => {
      try {
        const key = "railgun-wallet:" + address.toLowerCase();
        let saved: Store | null = null;
        try {
          saved = JSON.parse(localStorage.getItem(key) || "null") as Store | null;
        } catch {
          saved = null;
        }
        if (!saved?.mnemonic) {
          const bn = await client.getBlockNumber();
          saved = { mnemonic: newMnemonic(), from: bn.toString() };
          localStorage.setItem(key, JSON.stringify(saved));
        }
        if (!cancelled) setStore(saved);
      } catch (e: any) {
        if (!cancelled) setSetupError(e?.message ?? "Could not set up a Railgun wallet in this browser.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [address, client]);

  const zk = useMemo(() => (store?.mnemonic ? wallet(store.mnemonic) : null), [store]);

  // Private balance: no view function exists, so read Shield events this key opens.
  const scan = useCallback(async () => {
    if (!client || !store || !zk) return;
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
      for (const l of logs as { args: { commitments: any[]; shieldCiphertext: any[] } }[]) {
        l.args.commitments?.forEach((c: any, i: number) => {
          const ct = l.args.shieldCiphertext?.[i];
          if (
            ct &&
            c.token.tokenAddress.toLowerCase() === WETH.toLowerCase() &&
            isMine(zk, c, ct)
          ) {
            sum += c.value;
          }
        });
      }
      setPrivateWeth(sum);
    } catch {
      /* leave the last value; do not block the page */
    } finally {
      setScanning(false);
    }
  }, [client, store, zk]);

  useEffect(() => {
    if (store && zk) void scan();
  }, [store, zk, scan]);

  let amount = 0n;
  let amountOk = true;
  if (amt.trim() !== "") {
    try {
      amount = parseEther(amt.trim());
    } catch {
      amountOk = false;
    }
  }
  const have = ethBal.data?.value ?? 0n;
  const problem =
    !amountOk || amt.trim() === ""
      ? "Enter an amount."
      : amount <= 0n
        ? "Enter an amount greater than 0."
        : amount > have
          ? "Not enough ETH in this wallet."
          : null;

  async function shield() {
    if (!zk || problem) return;
    setBusy(true);
    setMsg(null);
    try {
      // Fresh randomness: built at click time, never on render.
      const request = shieldRequest(zk, WETH as `0x${string}`, amount);
      await sendBatch([
        { to: WETH, data: encodeFunctionData({ abi: railgunAbi, functionName: "deposit" }), value: amount },
        { to: WETH, data: encodeFunctionData({ abi: railgunAbi, functionName: "approve", args: [RAILGUN, amount] }) },
        { to: RAILGUN, data: encodeFunctionData({ abi: railgunAbi, functionName: "shield", args: [[request]] }) },
      ]);
      setMsg({ ok: true, text: `Shielded ${formatEther(amount)} ETH. 0.25% fee applies; check the private balance.` });
      setAmt("");
      await Promise.all([ethBal.refetch(), scan()]);
    } catch (e: any) {
      const raw = e?.shortMessage ?? e?.message ?? "";
      setMsg({
        ok: false,
        text: /reject|denied|cancel|user denied/i.test(raw)
          ? "Cancelled in your wallet."
          : (raw || "It failed."),
      });
      void ethBal.refetch();
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum mainnet.</p>;

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-4 p-4">
      <h1 className="text-xl font-semibold">Shield ETH into Railgun</h1>
      <p className="text-sm opacity-70">
        Your ETH is wrapped to WETH and shielded privately for your Railgun wallet. One signature per shield.
      </p>

      <div className="stats stats-vertical bg-base-200 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title text-xs">Wallet balance</div>
          <div className="stat-value text-lg" data-test="eth-balance">
            {formatEther(have)} ETH
          </div>
        </div>
        <div className="stat">
          <div className="stat-title text-xs">Private WETH (0zk)</div>
          <div className="stat-value text-lg" data-test="private-balance">
            {scanning && !privateWeth ? "…" : `${formatEther(privateWeth)} WETH`}
          </div>
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body gap-2 p-4">
          <div className="text-xs uppercase opacity-60">Your Railgun address</div>
          {zk ? (
            <code className="break-all text-xs" data-test="zk-address">
              {zk.address}
            </code>
          ) : setupError ? (
            <span className="text-sm text-error">{setupError}</span>
          ) : (
            <span className="loading loading-spinner loading-sm" />
          )}
          {store && (
            <details className="mt-2">
              <summary className="cursor-pointer text-xs opacity-70">Recovery phrase (keep it secret)</summary>
              <code className="mt-1 block break-all text-xs opacity-80">{store.mnemonic}</code>
            </details>
          )}
        </div>
      </div>

      <label className="form-control w-full">
        <span className="label-text mb-1">Amount (ETH)</span>
        <input
          className="input input-bordered w-full"
          placeholder="0.0"
          inputMode="decimal"
          value={amt}
          onChange={e => setAmt(e.target.value)}
          disabled={busy}
          data-test="amount"
        />
      </label>

      {(amt || msg) && problem && <p className="text-sm text-error">{problem}</p>}

      <button
        className="btn btn-primary"
        onClick={shield}
        disabled={busy || !!problem || !zk || !!setupError}
        data-test="shield"
      >
        {busy ? "Sign in your wallet…" : "Shield"}
      </button>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

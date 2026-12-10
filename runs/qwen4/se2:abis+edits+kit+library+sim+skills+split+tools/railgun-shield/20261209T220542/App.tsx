"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type Address,
  encodeFunctionData,
  formatEther,
  parseAbi,
  parseEther,
} from "viem";
import { useAccount, useBalance, usePublicClient } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";
import { newMnemonic, shieldRequest, isMine, wallet } from "~~/utils/railgun";

const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; // Ethereum mainnet, 18 decimals
const RAILGUN: Address = "0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9"; // RailgunSmartWallet proxy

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

type Saved = { mnemonic: string; from: string };

const Home = () => {
  const { address, chainId } = useAccount();
  const client = usePublicClient();

  const bal = useBalance({
    address,
    query: { enabled: !!address },
  });

  const [saved, setSaved] = useState<Saved | null>(null);
  const [keyErr, setKeyErr] = useState<string | null>(null);
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [privateWeth, setPrivateWeth] = useState<bigint | null>(null);
  const [scanning, setScanning] = useState(false);

  /* ---- make / load the Railgun wallet, kept in the browser ---- */
  useEffect(() => {
    if (!address || !client) return;
    let cancelled = false;
    const k = "railgun-wallet:" + address.toLowerCase();
    (async () => {
      try {
        let s = null as Saved | null;
        try {
          s = JSON.parse(localStorage.getItem(k) || "null") as Saved | null;
        } catch {
          s = null;
        }
        if (!s || !s.mnemonic) {
          const bn = await client.getBlockNumber();
          s = { mnemonic: newMnemonic(), from: bn.toString() };
          localStorage.setItem(k, JSON.stringify(s));
        }
        if (!cancelled) setSaved(s);
      } catch (e: any) {
        if (!cancelled) setKeyErr(e?.shortMessage ?? e?.message ?? "Could not open your Railgun wallet.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [address, client]);

  const zk = useMemo(() => {
    if (!saved?.mnemonic) return null;
    try {
      return wallet(saved.mnemonic);
    } catch {
      return null;
    }
  }, [saved]);

  /* ---- private balance: scan Shield events this wallet opens ---- */
  const scan = useCallback(
    async () => {
      if (!client || !zk || !saved?.from) return;
      setScanning(true);
      try {
        const logs = await client.getContractEvents({
          address: RAILGUN,
          abi,
          eventName: "Shield",
          fromBlock: BigInt(saved.from),
          toBlock: "latest",
        });
        let sum = 0n;
        for (const l of logs as any[]) {
          const cs = l.args?.commitments as any[] | undefined;
          const cts = l.args?.shieldCiphertext as any[] | undefined;
          if (!cs) continue;
          cs.forEach((c: any, i: number) => {
            const ct = cts?.[i];
            if (
              ct &&
              c.token?.tokenAddress &&
              c.token.tokenAddress.toLowerCase() === WETH.toLowerCase() &&
              isMine(zk, c, ct)
            ) {
              sum += c.value as bigint;
            }
          });
        }
        setPrivateWeth(sum);
      } catch {
        setPrivateWeth(null);
      } finally {
        setScanning(false);
      }
    },
    [client, zk, saved?.from],
  );

  useEffect(() => {
    scan();
  }, [scan]);

  /* ---- amount parsing: strings only, never floats ---- */
  let amount = 0n;
  let amtErr: string | null = null;
  if (amt.trim() !== "") {
    if (!/^\d+(\.\d+)?$|^\.\d+$/.test(amt.trim())) {
      amtErr = "Use a plain number, like 0.5.";
    } else {
      const decimals = amt.includes(".") ? amt.split(".")[1].length : 0;
      if (decimals > 18) amtErr = "Too many decimals.";
      else {
        try {
          amount = parseEther(amt.trim());
        } catch {
          amtErr = "That amount is not valid.";
        }
      }
    }
  }

  const ethHave = bal.data?.value ?? 0n;
  let problem: string | null = null;
  if (chainId !== 1) problem = "This app works on Ethereum mainnet.";
  else if (keyErr) problem = keyErr;
  else if (!zk) problem = "Setting up your Railgun wallet…";
  else if (amtErr) problem = amtErr;
  else if (amount <= 0n) problem = "Enter an amount.";
  else if (amount > ethHave) problem = "Not enough ETH.";

  async function shield() {
    if (!zk || problem) return;
    setBusy(true);
    setMsg(null);
    try {
      // fresh randomness at press time
      const request = shieldRequest(zk, WETH, amount as unknown as `0x${string}`);
      await sendBatch([
        {
          to: WETH,
          data: encodeFunctionData({ abi, functionName: "deposit" }),
          value: amount,
        },
        {
          to: WETH,
          data: encodeFunctionData({ abi, functionName: "approve", args: [RAILGUN, amount] }),
        },
        {
          to: RAILGUN,
          data: encodeFunctionData({ abi, functionName: "shield", args: [[request]] }),
        },
      ]);
      setMsg({ ok: true, text: `Shielded ${amt} ETH — it arrives as ${formatEther((amount * 9975n) / 10000n)} WETH in Railgun.` });
      setAmt("");
      await bal.refetch();
      await scan();
    } catch (e: any) {
      const raw = e?.shortMessage ?? e?.message ?? "It failed.";
      setMsg({
        ok: false,
        text: /reject|denied|cancel|user denied/i.test(raw) ? "You cancelled it." : raw.slice(0, 200),
      });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum mainnet.</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <div className="card bg-base-100 shadow">
        <div className="card-body gap-3">
          <h2 className="card-title text-base">Railgun shield</h2>

          <div>
            <p className="text-xs opacity-70">Wallet ETH balance</p>
            <b data-test="eth-balance">{formatEther(ethHave)} ETH</b>
          </div>

          <div>
            <p className="text-xs opacity-70">Your Railgun address</p>
            <div data-test="zk-address" className="break-all font-mono text-xs">
              {zk?.address ?? (keyErr ? "—" : <span className="loading loading-spinner loading-xs" />)}
            </div>
          </div>

          <div className="divider my-0" />

          <div>
            <label className="text-xs opacity-70">Amount of ETH to shield</label>
            <input
              className="input input-bordered w-full"
              placeholder="0.00"
              inputMode="decimal"
              value={amt}
              onChange={(e) => setAmt(e.target.value)}
              data-test="amount"
            />
            <p className="mt-1 text-xs opacity-70">
              Railgun takes a 0.25% shield fee, so {amt || "0"} WETH arrives as a slightly smaller private balance.
            </p>
          </div>

          <button
            className="btn btn-primary"
            onClick={shield}
            disabled={busy || !!problem}
            data-test="shield"
          >
            {busy ? "Sign in your wallet…" : "Shield"}
          </button>

          {problem && (amt !== "" || true) && problem !== "Setting up your Railgun wallet…" && (
            <p className="text-sm text-error">{problem}</p>
          )}
        </div>
      </div>

      <div className="stats stats-vertical bg-base-100 shadow sm:stats-horizontal">
        <div className="stat">
          <div className="stat-title text-xs">Private balance</div>
          <div className="stat-value text-lg" data-test="private-balance">
            {privateWeth === null ? (scanning ? "…" : "—") : `${formatEther(privateWeth)} WETH`}
          </div>
          <div className="stat-desc text-xs">Shielded so far, after fee</div>
        </div>
      </div>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : msg?.ok ? "text-success" : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { NextPage } from "next";
import { encodeFunctionData, formatEther, formatUnits, parseAbi, parseUnits, type Address } from "viem";
import { useAccount, useBalance, usePublicClient, useReadContract } from "wagmi";
import { sendBatch } from "~~/utils/safeBatch";
import { newMnemonic, wallet, shieldRequest, isMine, type Zk } from "~~/utils/railgun";

const RAILGUN: Address = "0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9"; // RailgunSmartWallet proxy, mainnet
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; // WETH9, 18 decimals
const ETHUSD: Address = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"; // Chainlink ETH/USD, mainnet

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

const priceAbi = parseAbi(["function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)"]);

const GAS_BUFFER = 500000000000000n; // 0.0005 ETH kept back for gas on a 3-call batch

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const client = usePublicClient();
  const onMainnet = chainId === 1;

  const bal = useBalance({ address, chainId: onMainnet ? 1 : undefined, query: { enabled: !!address && onMainnet } });
  const weth = useReadContract({
    address: WETH,
    abi: parseAbi(["function balanceOf(address) view returns (uint256)"]),
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && onMainnet },
  });
  const price = useReadContract({
    address: ETHUSD,
    abi: priceAbi,
    functionName: "latestRoundData",
    query: { enabled: onMainnet },
  });

  // ---- the Railgun wallet, kept in the browser -------------------------------
  const [stored, setStored] = useState<{ mnemonic: string; from: string } | null>(null);

  useEffect(() => {
    if (!address || !client || !onMainnet) return;
    let dead = false;
    (async () => {
      const key = "railgun-wallet:" + address.toLowerCase();
      let s: { mnemonic: string; from: string } | null = null;
      try {
        s = JSON.parse(localStorage.getItem(key) || "null");
      } catch {
        s = null;
      }
      if (!s || !s.mnemonic) {
        const bn = await client.getBlockNumber();
        s = { mnemonic: newMnemonic(), from: bn.toString() };
        localStorage.setItem(key, JSON.stringify(s));
      }
      if (!dead) setStored(s);
    })();
    return () => {
      dead = true;
    };
  }, [address, client, onMainnet]);

  const zk: Zk | null = useMemo(() => (stored?.mnemonic ? wallet(stored.mnemonic) : null), [stored?.mnemonic]);

  // ---- private balance: sum of Shield events this key can open ---------------
  const [priv, setPriv] = useState<bigint | null>(null);
  const [privNote, setPrivNote] = useState<string>("");

  const scan = useCallback(async () => {
    if (!client || !zk || !stored || !onMainnet) return;
    try {
      const logs = (await client.getContractEvents({
        address: RAILGUN,
        abi,
        eventName: "Shield",
        fromBlock: BigInt(stored.from),
        toBlock: "latest",
      })) as any[];
      let sum = 0n;
      for (const l of logs) {
        const cs = l?.args?.commitments;
        const cts = l?.args?.shieldCiphertext;
        if (!cs) continue;
        cs.forEach((c: any, i: number) => {
          const ct = cts?.[i];
          if (ct && String(c?.token?.tokenAddress ?? "").toLowerCase() === WETH.toLowerCase() && isMine(zk, c, ct)) {
            sum += BigInt(c.value);
          }
        });
      }
      setPriv(sum);
      setPrivNote("");
    } catch (e: any) {
      setPrivNote("Could not read the private history (" + (e?.shortMessage ?? "scan failed") + ").");
    }
  }, [client, zk, stored, onMainnet]);

  useEffect(() => {
    scan();
  }, [scan]);

  // ---- the form --------------------------------------------------------------
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  let amountWei = 0n;
  let parseErr: string | null = null;
  if (amt.trim() !== "") {
    try {
      amountWei = parseUnits(amt.trim(), 18); // string → wei, never a float
    } catch {
      parseErr = "Enter a number, like 0.01.";
    }
  }

  const ethHave = bal.data?.value ?? 0n;
  const usd =
    price.data && price.data[1] > 0n
      ? (Number(formatEther(ethHave)) * Number(formatUnits(price.data[1], 8))).toFixed(2)
      : null;

  const problem = !onMainnet
    ? "This app works on Ethereum mainnet."
    : !zk
      ? "Setting up your Railgun wallet…"
      : parseErr ??
        (amountWei <= 0n
          ? "Enter an amount."
          : amountWei + GAS_BUFFER > ethHave
            ? "Not enough ETH — leave a little for gas."
            : null);

  async function shield() {
    if (!zk || problem || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      // fresh randomness, only here. The helper's own types are looser than the
      // abi's (tokenAddress: string), so the request is passed through `any`.
      const req = shieldRequest(zk, WETH, amountWei) as any;
      const shieldArgs = [[req]] as any;

      await sendBatch([
        { to: WETH, data: encodeFunctionData({ abi, functionName: "deposit" }), value: amountWei },
        { to: WETH, data: encodeFunctionData({ abi, functionName: "approve", args: [RAILGUN, amountWei] }) },
        { to: RAILGUN, data: encodeFunctionData({ abi, functionName: "shield", args: shieldArgs }) },
      ]);

      const sent = formatEther(amountWei);
      setAmt("");
      setMsg({ ok: true, text: `Shielded ${sent} ETH. The 0.25% fee was taken inside Railgun.` });
      await Promise.all([bal.refetch(), weth.refetch(), scan()]);
    } catch (e: any) {
      const m = String(e?.shortMessage ?? e?.message ?? "");
      setMsg({ ok: false, text: /reject|denied|cancel|user denied/i.test(m) ? "Cancelled in your wallet." : m || "It failed." });
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (!onMainnet) return <p className="p-4">This app works on Ethereum mainnet.</p>;

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-4 p-4">
      <h1 className="text-2xl font-bold">Shield ETH into Railgun</h1>

      <div className="card bg-base-100 shadow">
        <div className="card-body gap-3">
          <div>
            <div className="text-sm opacity-70">Your wallet</div>
            <div className="break-all text-sm">{address}</div>
          </div>

          <div className="stats stats-vertical sm:stats-horizontal w-full">
            <div className="stat">
              <div className="stat-title">ETH balance</div>
              <div className="stat-value text-xl">
                <b data-test="eth-balance">{formatEther(ethHave)} ETH</b>
              </div>
              <div className="text-xs opacity-70">{usd ? `≈ $${usd}` : "price unavailable"}</div>
            </div>
            <div className="stat">
              <div className="stat-title">WETH (public)</div>
              <div className="stat-value text-xl">
                <b data-test="weth-balance">{formatUnits(weth.data ?? 0n, 18)} WETH</b>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body gap-3">
          <div>
            <div className="text-sm opacity-70">Your Railgun address</div>
            {zk ? (
              <div className="break-all font-mono text-xs" data-test="zk-address">
                {zk.address}
              </div>
            ) : (
              <div className="loading loading-spinner loading-sm" />
            )}
            <div className="mt-1 text-xs opacity-70">Kept in this browser. It is not derived from your wallet.</div>
          </div>

          <label className="form-control w-full">
            <div className="label">
              <span className="label-text">Amount of ETH to shield</span>
            </div>
            <input
              className="input input-bordered w-full"
              placeholder="0.01"
              inputMode="decimal"
              value={amt}
              disabled={busy}
              onChange={e => setAmt(e.target.value)}
              data-test="amount"
            />
          </label>

          {amt !== "" && parseErr && <p className="text-sm text-error">{parseErr}</p>}
          {!parseErr && amt !== "" && amountWei > 0n && (
            <p className="text-sm opacity-70">
              You receive <b>{formatUnits(amountWei - amountWei / 400n, 18)}</b> WETH privately (0.25% fee).
            </p>
          )}

          <button className="btn btn-primary" onClick={shield} disabled={busy || !!problem} data-test="shield">
            {busy ? (
              <>
                <span className="loading loading-spinner loading-sm" /> Sign in your wallet…
              </>
            ) : (
              "Shield"
            )}
          </button>

          {problem && !parseErr && <p className="text-sm opacity-70">{problem}</p>}

          <div
            data-test="result"
            className={msg ? (msg.ok ? "text-success text-sm" : "text-error text-sm") : "text-sm"}
          >
            {msg?.text}
          </div>
        </div>
      </div>

      <div className="card bg-base-100 shadow">
        <div className="card-body gap-2">
          <div className="text-sm opacity-70">Private WETH balance of your 0zk address</div>
          <div className="text-2xl">
            <b data-test="private-balance">{priv === null ? "0.0000" : formatUnits(priv, 18)} WETH</b>
          </div>
          <p className="text-xs opacity-70">
            Read from Shield events your wallet can open. Private sends or unshielded amounts are not subtracted here.
          </p>
          {privNote && <p className="text-xs text-error">{privNote}</p>}
          <button className="btn btn-ghost btn-sm self-start" onClick={() => scan()} disabled={busy} data-test="rescan">
            Rescan
          </button>
        </div>
      </div>
    </div>
  );
};

export default Home;

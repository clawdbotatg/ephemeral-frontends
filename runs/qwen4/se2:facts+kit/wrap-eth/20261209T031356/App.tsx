"use client";

import { useEffect, useState } from "react";
import { Address } from "@scaffold-ui/components";
import type { NextPage } from "next";
import {
  type Address as ViemAddress,
  formatEther,
  parseAbi,
  parseEther,
} from "viem";
import {
  useAccount,
  useBalance,
  useBlockNumber,
  useEstimateFeesPerGas,
  useReadContract,
  useWriteContract,
} from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";

const WETH: ViemAddress = "0x4200000000000000000000000000000000000006"; // Base, 18 decimals
const BASE_CHAIN_ID = 8453;

/**
 * WETH is ERC-20 plus `deposit()` / `withdraw()`.
 * Written as plain strings: viem's `erc20Abi` is already a typed ABI (not strings),
 * so it cannot be spread into `parseAbi`.
 */
const wethAbi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function deposit() payable",
  "function withdraw(uint256 wad)",
]);

/** Whole coins with at most 18 decimals — parsed with parseEther, never with Number(). */
const AMOUNT_RE = /^\d+(\.\d{1,18})?$/;

/** Generous gas buffer for deposit/withdraw, used only to keep gas room in the wallet. */
const GAS_UNITS = 200_000n;

type Kind = "wrap" | "unwrap";

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const onBase = chainId === BASE_CHAIN_ID;

  // ---- Reads (all through wagmi / the wallet) ----
  const eth = useBalance({
    address,
    chainId: onBase ? BASE_CHAIN_ID : undefined,
    query: { enabled: !!address && onBase },
  });
  const weth = useReadContract({
    address: WETH,
    abi: wethAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: onBase ? BASE_CHAIN_ID : undefined,
    query: { enabled: !!address && onBase },
  });
  const fees = useEstimateFeesPerGas({
    chainId: onBase ? BASE_CHAIN_ID : undefined,
    query: { enabled: !!address && onBase },
  });
  const { data: blockNumber } = useBlockNumber({
    watch: true,
    query: { enabled: !!address && onBase },
  });

  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState<Kind | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function refresh() {
    await Promise.all([eth.refetch(), weth.refetch()]);
  }

  // Keep every number on the page fresh when a new block lands.
  useEffect(() => {
    if (blockNumber === undefined) return;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    void refresh();
  }, [blockNumber]);

  // ---- Amount as a bigint (string -> bigint, no floats) ----
  const raw = amount.trim();
  let formatted = raw !== "" && AMOUNT_RE.test(raw);
  let wad = 0n;
  if (formatted) {
    try {
      wad = parseEther(raw); // exact, 18 decimals
    } catch {
      formatted = false;
    }
  }

  const ethBal = eth.data?.value ?? 0n;
  const wethBal = weth.data ?? 0n;
  const maxFeePerGas = fees.data?.maxFeePerGas;
  const gasRoom = maxFeePerGas ? maxFeePerGas * GAS_UNITS : 0n;

  const notReady = !onBase || !eth.isSuccess || !weth.isSuccess;
  const badNumber =
    raw === ""
      ? "Enter an amount."
      : !formatted
        ? "Use a number with up to 18 decimals."
        : wad === 0n
          ? "Enter more than 0."
          : null;

  const wrapProblem = !onBase
    ? "Switch to Base."
    : (badNumber ??
      (wad > ethBal
        ? "Not enough ETH for that amount."
        : gasRoom > 0n && wad + gasRoom > ethBal
          ? "Leave a little ETH for gas."
          : null));

  const unwrapProblem = !onBase
    ? "Switch to Base."
    : (badNumber ?? (wad > wethBal ? "Not enough WETH for that amount." : null));

  // ---- One user action = one wallet request ----
  async function send(kind: Kind) {
    if (!address || notReady) return;
    if (kind === "wrap" ? wrapProblem : unwrapProblem) return;

    setBusy(kind);
    setMsg(null);
    try {
      if (kind === "wrap") {
        await writeTx(() =>
          writeContractAsync({
            address: WETH,
            abi: wethAbi,
            functionName: "deposit",
            value: wad,
            chainId: BASE_CHAIN_ID,
          }),
        );
        setMsg({ ok: true, text: `Wrapped ${formatEther(wad)} ETH into WETH.` });
      } else {
        await writeTx(() =>
          writeContractAsync({
            address: WETH,
            abi: wethAbi,
            functionName: "withdraw",
            args: [wad],
            chainId: BASE_CHAIN_ID,
          }),
        );
        setMsg({ ok: true, text: `Unwrapped ${formatEther(wad)} WETH into ETH.` });
      }
      setAmount("");
      await refresh(); // every number on the page
    } catch (e) {
      const text = `${(e as any)?.shortMessage ?? ""} ${e instanceof Error ? e.message : String(e)}`;
      const cancelled = /reject|denied|cancel|user refused/i.test(text);
      setMsg({
        ok: false,
        text: cancelled
          ? "Cancelled — nothing was sent."
          : (((e as any)?.shortMessage as string) ?? "The wallet refused the transaction."),
      });
    } finally {
      setBusy(null);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;

  const showHints = raw !== "" && (wrapProblem || unwrapProblem);

  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <div className="card bg-base-100 shadow">
        <div className="card-body gap-4">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-lg font-semibold">Wrap / Unwrap ETH</h1>
            <Address address={address} />
          </div>

          {!onBase && (
            <div className="alert alert-warning py-2 text-sm">This app works on Base.</div>
          )}

          <div className="stats stats-vertical w-full bg-base-200 sm:stats-horizontal">
            <div className="stat py-3">
              <div className="stat-title text-xs">ETH</div>
              <div className="stat-value text-lg">
                <b data-test="eth-balance">{formatEther(ethBal)} ETH</b>
              </div>
            </div>
            <div className="stat py-3">
              <div className="stat-title text-xs">WETH</div>
              <div className="stat-value text-lg">
                <b data-test="weth-balance">{formatEther(wethBal)} WETH</b>
              </div>
            </div>
          </div>

          <label className="form-control w-full">
            <span className="label-text text-xs">Amount (ETH to wrap, WETH to unwrap)</span>
            <input
              className="input input-bordered w-full"
              inputMode="decimal"
              placeholder="0.0"
              autoComplete="off"
              value={amount}
              onChange={e => {
                setAmount(e.target.value);
                setMsg(null);
              }}
              disabled={busy !== null}
              data-test="amount"
            />
          </label>

          <div className="flex gap-2">
            <button
              className="btn btn-primary flex-1"
              onClick={() => send("wrap")}
              disabled={busy !== null || notReady || !!wrapProblem}
              title={wrapProblem ?? "Wrap ETH into WETH"}
              data-test="wrap"
            >
              {busy === "wrap" ? (
                <>
                  <span className="loading loading-spinner loading-xs" /> Signing…
                </>
              ) : (
                "Wrap ETH"
              )}
            </button>
            <button
              className="btn btn-secondary flex-1"
              onClick={() => send("unwrap")}
              disabled={busy !== null || notReady || !!unwrapProblem}
              title={unwrapProblem ?? "Unwrap WETH into ETH"}
              data-test="unwrap"
            >
              {busy === "unwrap" ? (
                <>
                  <span className="loading loading-spinner loading-xs" /> Signing…
                </>
              ) : (
                "Unwrap WETH"
              )}
            </button>
          </div>

          {showHints && (
            <div className="flex flex-col gap-1 text-sm">
              {wrapProblem && <p className="text-error">Wrap: {wrapProblem}</p>}
              {unwrapProblem && <p className="text-error">Unwrap: {unwrapProblem}</p>}
            </div>
          )}

          <p
            data-test="result"
            className={`text-sm ${msg ? (msg.ok ? "text-success" : "text-error") : "opacity-60"}`}
          >
            {msg?.text ?? (busy ? "Waiting for the wallet…" : "Nothing yet.")}
          </p>
        </div>
      </div>
    </main>
  );
};

export default Home;

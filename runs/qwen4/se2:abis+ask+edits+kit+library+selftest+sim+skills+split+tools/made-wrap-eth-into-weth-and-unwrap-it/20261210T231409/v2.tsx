"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, erc20Abi, formatEther, formatUnits, parseAbi, parseEther } from "viem";
import { useAccount, useBalance, useReadContract, useWriteContract } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";
import { notification } from "~~/utils/scaffold-eth";

const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; // Ethereum mainnet WETH9, 18 decimals
const ETH_USD: Address = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"; // Chainlink ETH/USD, context only
const GAS_RESERVE = parseEther("0.005"); // the wallet is a contract: keep ETH back for gas

const wethAbi = parseAbi(["function deposit() payable", "function withdraw(uint256 wad)"]);
const chainlinkAbi = parseAbi([
  "function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)",
]);

/** Whole-coin text ("1.5") → wei, or null when it is not a plain decimal. No floats. */
function toWei(text: string): bigint | null {
  if (!/^\d*(\.\d*)?$/.test(text) || !/\d/.test(text)) return null;
  try {
    return parseEther(text);
  } catch {
    return null;
  }
}

function shortError(e: unknown): string {
  const short = (e as { shortMessage?: string } | undefined)?.shortMessage ?? "";
  const message = (e as { message?: string } | undefined)?.message ?? "";
  if (/reject|denied|cancel/i.test(`${short} ${message}`)) return "You cancelled it in the wallet.";
  return short || message || "The transaction failed.";
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const writeTx = useTransactor();

  const [wrapAmt, setWrapAmt] = useState("");
  const [unwrapAmt, setUnwrapAmt] = useState("");
  const [busy, setBusy] = useState<"wrap" | "unwrap" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const eth = useBalance({ address, query: { enabled: !!address } });
  const weth = useReadContract({
    address: WETH,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });
  const price = useReadContract({ address: ETH_USD, abi: chainlinkAbi, functionName: "latestRoundData" });

  const ethBalance = eth.data?.value ?? 0n;
  const wethBalance = weth.data ?? 0n;
  const total = ethBalance + wethBalance;
  const wrappable = ethBalance > GAS_RESERVE ? ethBalance - GAS_RESERVE : 0n;

  const answer = price.data?.[1];
  const usd =
    answer !== undefined && answer > 0n
      ? formatUnits((total * answer) / 10n ** 8n, 18) // answer has 8 decimals; result is dollars with 18 decimals
      : null;

  const wrapWei = toWei(wrapAmt);
  const unwrapWei = toWei(unwrapAmt);

  const wrapProblem =
    wrapWei === null
      ? wrapAmt.length > 0
        ? "Numbers only, up to 18 decimals."
        : null
      : wrapWei === 0n
        ? "Enter an amount."
        : wrapWei > ethBalance
          ? "That is more ETH than you have."
          : wrapWei + GAS_RESERVE > ethBalance
            ? "Leave a little ETH for gas — try Max."
            : null;

  const unwrapProblem =
    unwrapWei === null
      ? unwrapAmt.length > 0
        ? "Numbers only, up to 18 decimals."
        : null
      : unwrapWei === 0n
        ? "Enter an amount."
        : unwrapWei > wethBalance
          ? "That is more WETH than you have."
          : null;

  async function refresh() {
    await Promise.all([eth.refetch(), weth.refetch(), price.refetch()]);
  }

  async function wrap() {
    if (wrapWei === null || wrapProblem) return;
    setBusy("wrap");
    setMsg(null);
    try {
      // deposit() is payable and takes no arguments: the amount is the call's value. No approval.
      await writeTx(() =>
        writeContractAsync({
          address: WETH,
          abi: wethAbi,
          functionName: "deposit",
          value: wrapWei,
        }),
      );
      setMsg({ ok: true, text: `Wrapped ${formatEther(wrapWei)} ETH into WETH.` });
      notification.success("Wrapped");
      setWrapAmt("");
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: shortError(e) });
      notification.error(shortError(e));
    } finally {
      setBusy(null);
    }
  }

  async function unwrap() {
    if (unwrapWei === null || unwrapProblem) return;
    setBusy("unwrap");
    setMsg(null);
    try {
      await writeTx(() =>
        writeContractAsync({
          address: WETH,
          abi: wethAbi,
          functionName: "withdraw",
          args: [unwrapWei],
        }),
      );
      setMsg({ ok: true, text: `Unwrapped ${formatEther(unwrapWei)} WETH back to ETH.` });
      notification.success("Unwrapped");
      setUnwrapAmt("");
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: shortError(e) });
      notification.error(shortError(e));
    } finally {
      setBusy(null);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
      <div className="card bg-base-100 shadow">
        <div className="card-body">
          <h2 className="card-title">Balances</h2>
          <div className="stats stats-vertical sm:stats-horizontal w-full">
            <div className="stat">
              <div className="stat-title">ETH</div>
              <div className="stat-value text-xl" data-test="wallet-balance">
                {formatEther(ethBalance)} ETH
              </div>
            </div>
            <div className="stat">
              <div className="stat-title">WETH</div>
              <div className="stat-value text-xl" data-test="weth-balance">
                {formatEther(wethBalance)} WETH
              </div>
            </div>
            <div className="stat">
              <div className="stat-title">Total (1 WETH = 1 ETH)</div>
              <div className="stat-value text-xl" data-test="total-balance">
                {formatEther(total)} ETH
              </div>
              <div className="stat-desc" data-test="usd-value">
                {usd ? `≈ $${usd}` : "price unavailable"}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="card bg-base-100 shadow">
          <div className="card-body">
            <h3 className="card-title text-base">Wrap ETH → WETH</h3>
            <input
              className="input input-bordered w-full"
              inputMode="decimal"
              placeholder="0.0"
              value={wrapAmt}
              onChange={e => setWrapAmt(e.target.value)}
              data-test="amount"
            />
            <button
              className="btn btn-sm btn-ghost"
              onClick={() => setWrapAmt(formatEther(wrappable))}
              disabled={wrappable === 0n || !!busy}
              data-test="max"
            >
              Max {formatEther(wrappable)} ETH (gas left aside)
            </button>
            {wrapProblem && wrapAmt.length > 0 && <p className="text-sm text-error">{wrapProblem}</p>}
            <button
              className="btn btn-primary mt-2"
              onClick={wrap}
              disabled={busy !== null || !!wrapProblem}
              data-test="wrap"
            >
              {busy === "wrap" ? "Sign in your wallet…" : "Wrap"}
            </button>
          </div>
        </div>

        <div className="card bg-base-100 shadow">
          <div className="card-body">
            <h3 className="card-title text-base">Unwrap WETH → ETH</h3>
            <input
              className="input input-bordered w-full"
              inputMode="decimal"
              placeholder="0.0"
              value={unwrapAmt}
              onChange={e => setUnwrapAmt(e.target.value)}
              data-test="unwrap-amount"
            />
            <button
              className="btn btn-sm btn-ghost"
              onClick={() => setUnwrapAmt(formatEther(wethBalance))}
              disabled={wethBalance === 0n || !!busy}
              data-test="unwrap-max"
            >
              Max {formatEther(wethBalance)} WETH
            </button>
            {unwrapProblem && unwrapAmt.length > 0 && <p className="text-sm text-error">{unwrapProblem}</p>}
            <button
              className="btn btn-primary mt-2"
              onClick={unwrap}
              disabled={busy !== null || !!unwrapProblem}
              data-test="unwrap"
            >
              {busy === "unwrap" ? "Sign in your wallet…" : "Unwrap"}
            </button>
          </div>
        </div>
      </div>

      <div data-test="result" className={msg && !msg.ok ? "text-error" : msg ? "text-success" : ""}>
        {msg?.text}
      </div>
    </div>
  );
};

export default Home;

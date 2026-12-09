"use client";

import { useState } from "react";
import type { NextPage } from "next";
import { type Address, erc20Abi, parseAbi, parseEther } from "viem";
import { useAccount, useBalance, useReadContract, useSendTransaction } from "wagmi";
import { useTransactor } from "~~/hooks/scaffold-eth";
import { notification } from "~~/utils/scaffold-eth";

const WSTETH: Address = "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"; // Ethereum, 18 decimals, stake endpoint

const wstEthAbi = parseAbi([
  "function stEthPerToken() view returns (uint256)",
  "function getWstETHByStETH(uint256 _stETHAmount) view returns (uint256)",
]);

const WAD = 10n ** 18n;

/** Format base units as a fixed-decimal string, with bigints only (no floats). */
function fmt(value: bigint, unitDecimals: number, places: number): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const diff = unitDecimals - places;
  const scaled = diff >= 0 ? abs / 10n ** BigInt(diff) : abs * 10n ** BigInt(-diff);
  const digits = scaled.toString().padStart(places + 1, "0");
  const cut = digits.length - places;
  const whole = digits.slice(0, cut).replace(/^0+(?=\d)/, "") || "0";
  const frac = places > 0 ? `.${digits.slice(cut)}` : "";
  return `${negative ? "-" : ""}${whole}${frac}`;
}

const Home: NextPage = () => {
  const { address, chainId } = useAccount();
  const eth = useBalance({ address, query: { enabled: !!address } });

  const wstEth = useReadContract({
    address: WSTETH,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });

  const rate = useReadContract({
    address: WSTETH,
    abi: wstEthAbi,
    functionName: "stEthPerToken",
    query: { enabled: chainId === 1 },
  });

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [addressInput, setAddressInput] = useState("");
  const { sendTransactionAsync } = useSendTransaction();
  const writeTx = useTransactor();

  // Whole coins typed ("1.5") -> wei. parseEther is string-only, never a float.
  let amountWei: bigint | null = null;
  let parseError: string | null = null;
  if (addressInput.trim() === "") {
    parseError = null;
  } else if (!/^\d*\.?\d*$/.test(addressInput.trim())) {
    parseError = "Enter a number.";
  } else {
    try {
      amountWei = parseEther(addressInput.trim());
    } catch {
      parseError = "Enter a number, e.g. 1.5";
    }
  }

  const haveEth = eth.data?.value ?? 0n;
  const haveWstEth = wstEth.data ?? 0n;
  const perToken = rate.data ?? 0n;

  const quote = useReadContract({
    address: WSTETH,
    abi: wstEthAbi,
    functionName: "getWstETHByStETH",
    args: amountWei && amountWei > 0n ? [amountWei] : undefined,
    query: { enabled: chainId === 1 && !!amountWei && amountWei > 0n },
  });

  // Same math the contract does (rayDiv), shown while the on-chain quote loads.
  const estimated =
    amountWei && amountWei > 0n && perToken > 0n ? (amountWei * WAD) / perToken : null;
  const receiveWei = quote.data ?? estimated;

  const problem =
    parseError ??
    (amountWei !== null && amountWei <= 0n
      ? "Enter an amount."
      : amountWei !== null && amountWei > haveEth
        ? "Not enough ETH."
        : amountWei !== null && receiveWei !== null && receiveWei <= 0n
          ? "That amount is too small."
          : null);

  const enabled =
    chainId === 1 && !!address && !busy && amountWei !== null && amountWei > 0n && !problem;

  async function refresh() {
    await Promise.all([eth.refetch(), wstEth.refetch(), rate.refetch(), quote.refetch()]);
  }

  async function stake() {
    if (!enabled || amountWei === null) return;
    setBusy(true);
    setMsg(null);
    const typed = addressInput.trim();
    try {
      // One call: a plain ETH transfer to the wstETH contract stakes and mints wstETH.
      await writeTx(() => sendTransactionAsync({ to: WSTETH, value: amountWei as bigint }));
      setAddressInput("");
      setMsg({ ok: true, text: `Staked ${typed} ETH — wstETH is on its way to your wallet.` });
      notification.success("Staked with Lido.");
      await refresh();
    } catch (e: any) {
      const text = /reject|denied|cancel|user denied/i.test(e?.message ?? "")
        ? "Cancelled."
        : ((e?.shortMessage ?? e?.message ?? "The stake failed.") as string);
      setMsg({ ok: false, text });
      notification.error(text);
    } finally {
      setBusy(false);
    }
  }

  if (!address) return <p className="p-4">Connecting…</p>;
  if (chainId !== 1) return <p className="p-4">This app works on Ethereum.</p>;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
      <div className="card bg-base-100 shadow">
        <div className="card-body">
          <h2 className="card-title text-lg">Stake ETH with Lido</h2>
          <p className="text-sm opacity-70">Send ETH to Lido and receive wstETH. No approvals.</p>

          <div className="stats stats-vertical w-full">
            <div className="stat py-2">
              <div className="stat-title text-xs">ETH balance</div>
              <div className="stat-value text-lg" data-test="eth-balance">
                {eth.isLoading ? "…" : `${fmt(haveEth, 18, 4)} ETH`}
              </div>
            </div>
            <div className="stat py-2">
              <div className="stat-title text-xs">wstETH balance</div>
              <div className="stat-value text-lg" data-test="wsteth-balance">
                {wstEth.isLoading ? "…" : `${fmt(haveWstEth, 18, 4)} wstETH`}
              </div>
            </div>
            <div className="stat py-2">
              <div className="stat-title text-xs">1 wstETH costs</div>
              <div className="stat-value text-lg" data-test="rate">
                {perToken > 0n ? `${fmt(perToken, 18, 4)} ETH` : "…"}
              </div>
            </div>
          </div>

          <label className="label py-1" htmlFor="amount">
            <span className="label-text">Amount (ETH)</span>
          </label>
          <input
            id="amount"
            className="input input-bordered w-full"
            inputMode="decimal"
            placeholder="0.0"
            value={addressInput}
            onChange={e => setAddressInput(e.target.value)}
            disabled={busy}
            data-test="amount"
          />

          <div className="text-sm">
            You receive{" "}
            <b data-test="receive">
              {addressInput.trim() === "" || receiveWei === null
                ? "—"
                : `${fmt(receiveWei, 18, 6)} wstETH`}
            </b>
          </div>

          {parseError && <p className="text-sm text-error">{parseError}</p>}
          {!parseError && problem && <p className="text-sm opacity-70">{problem}</p>}

          <button className="btn btn-primary w-full" onClick={stake} disabled={!enabled} data-test="stake">
            {busy ? (
              <>
                <span className="loading loading-spinner loading-sm" /> Sign in your wallet…
              </>
            ) : (
              "Stake"
            )}
          </button>

          <div data-test="result" className={msg && !msg.ok ? "text-error" : "text-success"}>
            {msg?.text}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Home;

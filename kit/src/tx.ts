import type { Address, Hex, PublicClient } from "viem";
import { usePublicClient } from "wagmi";
import { safeProvider, sdk } from "./safe";

export type Call = { to: Address; data: Hex; value?: bigint };

/**
 * Send one or more calls as ONE Safe transaction (a batch when there are several).
 * Returns the hash the host gave back (a safeTxHash on Safe{Wallet}, the tx hash on Instant Wallet).
 */
export async function sendCalls(calls: Call[]): Promise<Hex> {
  const { safeTxHash } = await sdk.txs.send({
    txs: calls.map(c => ({ to: c.to, data: c.data, value: (c.value ?? 0n).toString() })),
  });
  return safeTxHash as Hex;
}

/**
 * Wait for the receipt. The provider maps a safeTxHash to the real tx hash through
 * getTxBySafeTxHash on every poll, so this works on both hosts, including Safes that
 * need more signatures first. Throws if the transaction reverted.
 */
export async function waitReceipt(hash: Hex, everyMs = 1500): Promise<{ transactionHash: Hex; status: Hex }> {
  const p = await safeProvider();
  for (;;) {
    const r = (await p.request({ method: "eth_getTransactionReceipt", params: [hash] }).catch(() => null)) as { transactionHash: Hex; status: Hex } | null;
    if (r) {
      if (r.status === "0x0") throw new Error("The transaction failed on chain.");
      return r;
    }
    await new Promise(res => setTimeout(res, everyMs));
  }
}

/** Ask the wallet to run these calls as one transaction and wait until it is on chain. */
export async function send(calls: Call[]) {
  return waitReceipt(await sendCalls(calls));
}

/** A viem PublicClient that reads through the wallet (wagmi's usePublicClient, typed plainly). */
export function useClient(): PublicClient {
  return usePublicClient() as unknown as PublicClient;
}

export function errText(e: unknown): string {
  const any = e as { shortMessage?: string; message?: string };
  const m = any?.shortMessage || any?.message || String(e);
  if (/reject|denied|cancel/i.test(m)) return "Cancelled.";
  return m.length > 200 ? m.slice(0, 200) + "…" : m;
}

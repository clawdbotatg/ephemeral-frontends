import type { Address, Hex } from "viem";
import { safeProvider, sdk } from "~~/services/web3/safe";

export type Call = { to: Address; data: Hex; value?: bigint };

/**
 * Send several calls as ONE wallet transaction (the user signs once), and wait until it is on chain.
 * Throws if the user cancels or it fails on chain.
 */
export async function sendBatch(calls: Call[]): Promise<Hex> {
  const { safeTxHash } = await sdk.txs.send({ txs: calls.map(c => ({ to: c.to, data: c.data, value: (c.value ?? 0n).toString() })) });
  const p = await safeProvider();
  for (;;) {
    const r = (await p.request({ method: "eth_getTransactionReceipt", params: [safeTxHash] }).catch(() => null)) as { transactionHash: Hex; status: Hex } | null;
    if (r) {
      if (r.status === "0x0") throw new Error("The transaction failed on chain.");
      return r.transactionHash;
    }
    await new Promise(res => setTimeout(res, 1500));
  }
}

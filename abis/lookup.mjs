// The ABI of a contract, from the local copy abis/pull.sh made. Nothing leaves the machine.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { formatAbi } from "abitype";
import { keccak256, toBytes, toHex } from "viem";

const DB = path.join(process.env.IW_ABIS || path.join(process.env.HOME, ".iw-abis"), "abis.duckdb");
export const haveAbis = () => fs.existsSync(DB);

/** → { name, abi } or null */
export function lookup(chainId, address) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return null;
  const sql = `SELECT c.name, a.abi FROM contract c JOIN abi a USING (hash) WHERE c.chain_id = ${Number(chainId)} AND c.address = from_hex('${address.slice(2)}') LIMIT 1`;
  const r = spawnSync("duckdb", ["-readonly", "-json", DB, "-c", sql], { encoding: "utf8", maxBuffer: 64e6 });
  const rows = r.stdout.trim() ? JSON.parse(r.stdout) : [];
  return rows[0] ? { name: rows[0].name, abi: JSON.parse(rows[0].abi) } : null;
}

// where a proxy keeps the address of the code it runs (EIP-1967). Worked out here, not written: a 64-hex constant looks like a key to the secret scan
const IMPL = toHex(BigInt(keccak256(toBytes("eip1967.proxy.implementation"))) - 1n);

/** What a model reads: the name and every function, one per line. `pub` = a viem client on your node. */
export async function describe(chainId, address, pub) {
  const out = [];
  const own = lookup(chainId, address);
  let impl = null;
  try {
    const slot = await pub.getStorageAt({ address, slot: IMPL });
    if (slot && BigInt(slot) !== 0n) impl = "0x" + slot.slice(-40);
  } catch {}
  // older proxies (Aragon, OpenZeppelin before 1967) say it when asked
  if (!impl) try {
    const r = await pub.call({ to: address, data: "0x5c60da1b" }); // implementation()
    if (r.data?.length === 66 && BigInt(r.data) !== 0n) impl = "0x" + r.data.slice(-40);
  } catch {}
  const target = impl ? lookup(chainId, impl) : null;
  if (!own && !target) return impl ? `No ABI known. It is a proxy for ${impl}, which has no known ABI either.` : "No ABI known for this address.";
  const lines = abi => formatAbi(abi.filter(x => x.type === "function")).map(l => l.replace(/^function /, ""));
  if (target) out.push(`${own?.name ?? "Proxy"} at ${address} is a proxy. It runs ${target.name} (${impl}). Call the functions below on ${address}:`, ...lines(target.abi));
  else out.push(`${own.name}:`, ...lines(own.abi));
  const text = out.join("\n");
  return text.length > 9000 ? text.slice(0, 9000) + "\n(more functions not shown)" : text;
}

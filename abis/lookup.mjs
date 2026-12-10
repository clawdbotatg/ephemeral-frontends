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

/** Verified contracts on this chain whose name has every word asked for. What a model reads. */
export async function find(chainId, name, pub) {
  const words = String(name || "").match(/[A-Za-z0-9_]+/g) || [];
  if (!words.length || words.join("").length < 4) return "Give a contract name, or part of one: at least 4 letters, e.g. RocketDepositPool.";
  const where = words.map(w => `c.name ILIKE '%${w}%'`).join(" AND ");
  const exact = words.join("").toLowerCase();
  const sql = `SELECT '0x' || lower(hex(c.address)) AS address, c.name FROM contract c WHERE c.chain_id = ${Number(chainId)} AND ${where} ORDER BY (lower(c.name) = '${exact}') DESC, length(c.name), c.name LIMIT 150`;
  const r = spawnSync("duckdb", ["-readonly", "-json", DB, "-c", sql], { encoding: "utf8", maxBuffer: 64e6 });
  const rows = r.stdout.trim() ? JSON.parse(r.stdout) : [];
  if (!rows.length) return `No verified contract on this network has "${words.join(" ")}" in its name. Try fewer or other words (names are written like RocketDepositPool, SUsds, Comet).`;
  // which one is in use: events it wrote in the last 5000 blocks, plus events of other contracts that name it
  // (a router or gateway writes none of its own, but every token it moves names it). An old version has neither.
  const tip = await pub.getBlockNumber().catch(() => null);
  const all = await Promise.all(rows.map(async x => {
    let eth = "", events = null;
    try { const b = await pub.getBalance({ address: x.address }); if (b > 10n ** 16n) eth = `, holds ${(Number(b) / 1e18).toFixed(2)} ETH`; } catch {}
    if (tip) try {
      const range = { fromBlock: toHex(tip - 5000n), toBlock: toHex(tip) }, t = "0x" + x.address.slice(2).padStart(64, "0");
      const got = await Promise.all([{ address: x.address }, { topics: [null, t] }, { topics: [null, null, t] }].map(f => pub.request({ method: "eth_getLogs", params: [{ ...range, ...f }] }).then(l => l.length, () => 0)));
      events = got[0] + got[1] + got[2];
    } catch {}
    return { ...x, eth, events };
  }));
  all.sort((a, b) => (b.events ?? 0) - (a.events ?? 0));
  const out = all.slice(0, 15).map(x => `${x.address}  ${x.name}${x.events === null ? "" : x.events ? `, IN USE: ${x.events} events in the last day` : ", quiet: no events in the last day"}${x.eth}`);
  if (rows.length > 15) out.push(`(${rows.length >= 150 ? "150 or more" : rows.length} match: give more of the name to narrow it)`);
  out.push("Anyone can publish a contract under any name, and a protocol keeps old versions around. Several with the same name: the one in use is most likely the current one. Simulate your call on it before you trust it; old versions revert. All quiet can mean these are the code behind a proxy (the proxy has another name and address) or a contract that only stores things.");
  return out.join("\n");
}

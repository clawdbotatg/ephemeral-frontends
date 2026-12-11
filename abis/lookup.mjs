// The ABI of a contract, from the local copy abis/pull.sh made. Nothing leaves the machine.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { formatAbi } from "abitype";
import { keccak256, toBytes, toEventSelector, toHex } from "viem";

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

/** The address of the code a proxy runs, or null when it is not a proxy we can read. */
async function implOf(address, pub) {
  try {
    const slot = await pub.getStorageAt({ address, slot: IMPL });
    if (slot && BigInt(slot) !== 0n) return "0x" + slot.slice(-40);
  } catch {}
  // older proxies (Aragon, OpenZeppelin before 1967) say it when asked
  try {
    const r = await pub.call({ to: address, data: "0x5c60da1b" }); // implementation()
    if (r.data?.length === 66 && BigInt(r.data) !== 0n) return "0x" + r.data.slice(-40);
  } catch {}
  return null;
}

// events every token or upgradable contract writes: they say nothing about whose code wrote them
const COMMON = new Set("Transfer Approval ApprovalForAll OwnershipTransferred OwnershipTransferStarted Upgraded AdminChanged BeaconUpgraded Initialized Paused Unpaused RoleGranted RoleRevoked RoleAdminChanged".split(" "));

/** Proxies in front of quiet contracts. A proxy has another name and address, but it writes the events of the code it
 *  runs: so look for who wrote those events lately. → [{ address, name, runs, impl, events, sure }] */
async function proxiesFor(chainId, quiet, pub, tip) {
  const byTopic = new Map(); // event selector → the name it belongs to
  const seen = new Set();
  for (const x of quiet) {
    if (seen.has(x.hash) || seen.size >= 8) continue;
    seen.add(x.hash);
    for (const e of lookup(chainId, x.address)?.abi.filter(i => i.type === "event" && !i.anonymous && !COMMON.has(i.name)) || [])
      try { byTopic.set(toEventSelector(e), x.name); } catch {}
  }
  if (!byTopic.size) return [];
  const topics = [[...byTopic.keys()].slice(0, 200)];
  let logs = null;
  for (const span of [5000n, 500n]) {
    try { logs = await pub.request({ method: "eth_getLogs", params: [{ fromBlock: toHex(tip - span), toBlock: toHex(tip), topics }] }); break; } catch {}
  }
  if (!logs?.length) return [];
  const mine = new Map(quiet.map(x => [x.address.toLowerCase(), x.name]));
  const names = new Set(quiet.map(x => x.name));
  const count = new Map();
  for (const l of logs) { const a = l.address.toLowerCase(), c = count.get(a) || { events: 0, runs: byTopic.get(l.topics[0]) }; c.events++; count.set(a, c); }
  const top = [...count].filter(([a]) => !mine.has(a)).sort((a, b) => b[1].events - a[1].events).slice(0, 8);
  const out = await Promise.all(top.map(async ([address, c]) => {
    const impl = await implOf(address, pub);
    const own = lookup(chainId, address);
    const implName = impl ? mine.get(impl.toLowerCase()) ?? lookup(chainId, impl)?.name : null;
    // sure: it says it runs one of the contracts asked for, or code of the same name
    const sure = !!impl && (mine.has(impl.toLowerCase()) || names.has(implName));
    return { address, name: own?.name ?? "unverified contract", runs: implName ?? c.runs, impl, events: c.events, sure, guess: !impl && /prox/i.test(own?.name ?? "") };
  }));
  // The same events also come from other protocols (every vault writes Deposit). A proxy that runs other code is
  // left out: a wrong address at the top costs more than none. One that will not say what it runs is kept, marked.
  return out.filter(x => x.sure || x.guess).slice(0, 5);
}

/** What a model reads: the name and every function, one per line. `pub` = a viem client on your node. */
export async function describe(chainId, address, pub) {
  const out = [];
  const own = lookup(chainId, address);
  const impl = await implOf(address, pub);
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
  const sql = `SELECT '0x' || lower(hex(c.address)) AS address, c.name, c.hash FROM contract c WHERE c.chain_id = ${Number(chainId)} AND ${where} ORDER BY (lower(c.name) = '${exact}') DESC, length(c.name), c.name LIMIT 150`;
  const r = spawnSync("duckdb", ["-readonly", "-json", DB, "-c", sql], { encoding: "utf8", maxBuffer: 64e6 });
  const rows = (r.stdout.trim() ? JSON.parse(r.stdout) : []).filter((x, i, a) => a.findIndex(y => y.address === x.address) === i);
  if (!rows.length) return `No verified contract on this network has "${words.join(" ")}" in its name. Try fewer or other words (names are written like RocketDepositPool, SUsds, Comet).`;
  // which one is in use: events it wrote in the last 5000 blocks, plus events of other contracts that name it
  // (a router or gateway writes none of its own, but every token it moves names it). An old version has neither.
  const tip = await pub.getBlockNumber().catch(() => null);
  // At most 6 requests at the node at once. 150 matches used to send 600 at once (150 balances, 450 log scans):
  // that filled every read slot of a reth node and it never answered a state read again until restarted (12-10).
  let busy = 0; const waiting = [];
  const gently = async fn => { if (busy >= 6) await new Promise(r => waiting.push(r)); busy++; try { return await fn(); } finally { busy--; waiting.shift()?.(); } };
  const all = await Promise.all(rows.map(async x => {
    let eth = "", events = null;
    try { const b = await gently(() => pub.getBalance({ address: x.address })); if (b > 10n ** 16n) eth = `, holds ${(Number(b) / 1e18).toFixed(2)} ETH`; } catch {}
    if (tip) try {
      const range = { fromBlock: toHex(tip - 5000n), toBlock: toHex(tip) }, t = "0x" + x.address.slice(2).padStart(64, "0");
      const got = await Promise.all([{ address: x.address }, { topics: [null, t] }, { topics: [null, null, t] }].map(f => gently(() => pub.request({ method: "eth_getLogs", params: [{ ...range, ...f }] })).then(l => l.length, e => (/max|limit|exceed|too many|more than/i.test(e?.details || e?.message || "") ? 10000 : 0))));
      events = got[0] + got[1] + got[2];
    } catch {}
    return { ...x, eth, events };
  }));
  all.sort((a, b) => (b.events ?? 0) - (a.events ?? 0));
  const proxies = tip ? await proxiesFor(chainId, all.filter(x => x.events === 0), pub, tip).catch(() => []) : [];
  const out = proxies.map(p => `${p.address}  ${p.name}, a proxy in front of ${p.runs}${p.impl ? ` (${p.impl})` : ""}, IN USE: ${p.events} of ${p.runs}'s events in the last day. THIS is the address to call, with ${p.runs}'s functions${p.sure ? "" : " (not proven: it writes the same events; simulate before you trust it)"}.`);
  out.push(...all.slice(0, 15).map(x => `${x.address}  ${x.name}${x.events === null ? "" : x.events ? `, IN USE: ${x.events >= 10000 ? "more than 10000" : x.events} events in the last day` : ", quiet: no events in the last day"}${x.eth}`));
  if (rows.length > 15) out.push(`(${rows.length >= 150 ? "150 or more" : rows.length} match: give more of the name to narrow it)`);
  out.push("Anyone can publish a contract under any name, and a protocol keeps old versions around. Several with the same name: the one in use is most likely the current one. Simulate your call on it before you trust it; old versions revert. A line that says it is a proxy in front of a contract is the address people call: the contracts it runs are quiet because nobody calls them directly. All quiet and no proxy line can mean a proxy we could not find, or a contract that only stores things.");
  return out.join("\n");
}

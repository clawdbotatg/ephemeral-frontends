// Tools a model gets beside `read` and `abi`: try a transaction (simulate), and look a thing up by name (lookup).
// Both are local: the fork and the files in library/. Nothing is asked of anyone.
import fs from "node:fs";
import path from "node:path";
import { encodeAbiParameters, encodeFunctionData, erc20Abi, formatUnits, getAddress, keccak256, pad, parseAbiItem, parseEther, parseUnits, toHex } from "viem";
import { ROOT } from "./lib.mjs";

export const WALLET = "0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe"; // the test wallet, the same one the check uses
const TRANSFER = keccak256(toHex("Transfer(address,address,uint256)"));
const short = e => String(e.shortMessage || e.message || e).split("\n").slice(0, 3).join(" ").slice(0, 300);

export const cast = (v, t) =>
  t.endsWith("]") ? (typeof v === "string" ? JSON.parse(v) : v).map(x => cast(x, t.replace(/\[\d*\]$/, "")))
  : /^u?int/.test(t) ? BigInt(v)
  : t === "bool" ? v === true || v === "true"
  : t === "address" ? getAddress(String(v).toLowerCase())
  : v;

/** A signature a model wrote → an ABI item. `view` = add it when the model left the mutability out. */
export function item(signature, view = false) {
  let sig = String(signature).trim();
  if (!sig.startsWith("function ")) sig = "function " + sig;
  if (view && !/\b(view|pure|payable|nonpayable)\b/.test(sig)) sig = sig.replace(/\)\s*(returns|$)/, ") view $1");
  return parseAbiItem(sig);
}

/** Give the wallet an ERC-20 balance by finding where the token keeps balances. → true when it worked. */
async function give(fork, token, amount) {
  for (let slot = 0; slot < 60; slot++) {
    for (const key of [
      keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [WALLET, BigInt(slot)])), // Solidity
      keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "address" }], [BigInt(slot), WALLET])), // Vyper
    ]) {
      const snap = await fork.call("evm_snapshot");
      await fork.call("anvil_setStorageAt", [token, key, pad(toHex(amount))]);
      const got = await fork.erc20(token, WALLET).catch(() => -1n);
      if (got === amount) return true;
      await fork.call("evm_revert", [snap]);
    }
  }
  return false;
}

async function coin(fork, token) {
  const [symbol, decimals] = await Promise.all([
    fork.pub.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }).catch(() => "?"),
    fork.pub.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }).catch(() => 18),
  ]);
  return { symbol, decimals };
}

/**
 * Run calls from the test wallet on the fork, one after another, and say what moved. Nothing is kept.
 * { calls: [{ to, signature?, args?, data?, value? (wei) }], give?: { "<token address>": "whole coins" } }
 */
export async function simulate(fork, { calls = [], give: gifts = {} }) {
  if (!Array.isArray(calls) || !calls.length) return "Failed: give at least one call in `calls`.";
  const snap = await fork.call("evm_snapshot");
  const out = [];
  try {
    await fork.call("anvil_setBalance", [WALLET, toHex(parseEther("10"))]);
    out.push("The test wallet starts with 10 ETH" + (Object.keys(gifts).length ? " and:" : "."));
    for (const [t, whole] of Object.entries(gifts)) {
      const token = getAddress(String(t).toLowerCase());
      const c = await coin(fork, token);
      const ok = await give(fork, token, parseUnits(String(whole), c.decimals));
      out.push(ok ? `  ${whole} ${c.symbol}` : `  (could not give ${c.symbol}: its balances are not plain storage. Get it with an earlier call instead.)`);
    }
    const eth0 = await fork.eth(WALLET);
    const moved = new Map(); // token → net change for the wallet
    let n = 0, failed = false, gas = 0n;
    for (const c of calls) {
      n++;
      let to, data, label;
      try {
        to = getAddress(String(c.to).toLowerCase());
        if (c.signature) {
          const it = item(c.signature);
          data = encodeFunctionData({ abi: [it], functionName: it.name, args: it.inputs.map((x, i) => cast((c.args || [])[i], x.type)) });
          label = it.name;
        } else {
          data = c.data || "0x";
          label = data === "0x" ? "plain ETH transfer" : data.slice(0, 10);
        }
      } catch (e) {
        out.push(`Call ${n}: could not be built: ${short(e)}`);
        failed = true;
        break;
      }
      const value = toHex(BigInt(c.value || 0));
      if (((await fork.pub.getCode({ address: to })) ?? "0x") === "0x" && data !== "0x") {
        out.push(`Call ${n} (${label}): there is no contract at ${to} on this network.`);
        failed = true;
        break;
      }
      try {
        await fork.pub.call({ account: WALLET, to, data, value: BigInt(value) });
      } catch (e) {
        out.push(`Call ${n} (${label}) FAILS: ${short(e)}`);
        failed = true;
        break;
      }
      const hash = await fork.call("eth_sendTransaction", [{ from: WALLET, to, data, value }]);
      const r = await fork.pub.waitForTransactionReceipt({ hash });
      if (r.status !== "success") {
        out.push(`Call ${n} (${label}) FAILS when sent.`);
        failed = true;
        break;
      }
      gas += r.gasUsed * (r.effectiveGasPrice ?? 0n); // the wallet pays no gas for itself: leave it out
      out.push(`Call ${n} (${label}): works.`);
      for (const l of r.logs) {
        if (l.topics[0] !== TRANSFER || l.topics.length !== 3) continue;
        const from = "0x" + l.topics[1].slice(26), dest = "0x" + l.topics[2].slice(26), amt = BigInt(l.data === "0x" ? 0 : l.data);
        const k = getAddress(l.address);
        if (from === WALLET) moved.set(k, (moved.get(k) ?? 0n) - amt);
        if (dest === WALLET) moved.set(k, (moved.get(k) ?? 0n) + amt);
      }
    }
    if (failed) out.push("Calls after the failed one were not run.");
    const eth = (await fork.eth(WALLET)) - eth0 + gas;
    const lines = [];
    if (eth !== 0n) lines.push(`  ${eth > 0n ? "+" : ""}${formatUnits(eth, 18)} ETH`);
    for (const [t, d] of moved) {
      if (d === 0n) continue;
      const c = await coin(fork, t);
      lines.push(`  ${d > 0n ? "+" : ""}${formatUnits(d, c.decimals)} ${c.symbol} (${t})`);
    }
    out.push(lines.length ? "What changed in the wallet:" : "Nothing changed in the wallet.", ...lines);
  } catch (e) {
    out.push("Failed: " + short(e));
  } finally {
    await fork.call("evm_revert", [snap]).catch(() => {});
  }
  return out.join("\n");
}

// ---- the library: notes written ahead of time, one file per protocol or topic ----
const LIB = path.join(ROOT, "library");
const words = s => String(s).toLowerCase().match(/[a-z0-9]+/g) ?? [];
function sheets() {
  if (!fs.existsSync(LIB)) return [];
  return fs.readdirSync(LIB).filter(f => f.endsWith(".md")).map(f => {
    const text = fs.readFileSync(path.join(LIB, f), "utf8").trim();
    const [head, ...rest] = text.split("\n");
    // line 2 may list other names people use: "Also: lending, borrow, aUSDC"
    const also = /^also:/i.test(rest[0] || "") ? rest[0] : "";
    return { file: f, title: head.replace(/^#\s*/, ""), also, text };
  });
}
/** The notes that match a few words, best first. With no match: the list of what there is. */
export function lookup({ query = "" }) {
  const all = sheets();
  if (!all.length) return "The library is empty.";
  const q = [...new Set(words(query))];
  const scored = all
    .map(s => {
      const t = words(s.title + " " + s.also + " " + s.file), b = words(s.text);
      return { s, score: q.reduce((n, w) => n + (t.includes(w) ? 10 : 0) + Math.min(3, b.filter(x => x === w).length), 0) };
    })
    .filter(x => x.score >= 10)
    .sort((a, b) => b.score - a.score);
  const list = "Everything in the library: " + all.map(s => s.title).join("; ");
  if (!scored.length) return `Nothing matches "${query}". ${list}`;
  const top = scored.slice(0, 2).map(x => x.s.text.slice(0, 6000));
  const more = scored.slice(2, 8).map(x => x.s.title);
  return top.join("\n\n---\n\n") + (more.length ? `\n\n---\n\nAlso matching: ${more.join("; ")}` : "");
}

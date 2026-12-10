// Tools a model gets beside `read` and `abi`: try a transaction (simulate), and look a thing up by name (lookup).
// Both are local: the fork and the files in library/. Nothing is asked of anyone.
import fs from "node:fs";
import path from "node:path";
import { encodeAbiParameters, encodeFunctionData, erc20Abi, formatUnits, getAddress, keccak256, pad, parseAbiItem, parseEther, parseUnits, toHex } from "viem";
import { ROOT, open, startFork } from "./lib.mjs";

export const WALLET = "0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe"; // the test wallet, the same one the check uses
const TRANSFER = keccak256(toHex("Transfer(address,address,uint256)"));
const short = e => String(e.shortMessage || e.message || e).split("\n").slice(0, 3).join(" ").slice(0, 300);

/** A value a model wrote (strings, mostly) → what viem wants for this ABI parameter. `p` is the parameter, or its type. */
export function cast(v, p) {
  const t = typeof p === "string" ? p : p.type;
  const parse = x => (typeof x === "string" && /^\s*[\[{]/.test(x) ? JSON.parse(x) : x);
  if (t.endsWith("]")) {
    const inner = t.replace(/\[\d*\]$/, "");
    let list = parse(v);
    if (!Array.isArray(list)) list = [list]; // one value where a list goes
    return list.map(x => cast(x, typeof p === "string" ? inner : { ...p, type: inner }));
  }
  if (t === "tuple") {
    const parts = p.components ?? [];
    const o = parse(v);
    if (Array.isArray(o)) return parts.map((c, i) => cast(o[i], c));
    if (o && typeof o === "object") {
      if (parts.some(c => !c.name)) throw new Error("the struct in the signature has no field names, so give its values as a list in order: [\"0x…\", \"500\", …], or name the fields in the signature: (address tokenIn, address tokenOut, …)");
      const missing = parts.filter(c => !(c.name in o)).map(c => c.name);
      if (missing.length) throw new Error("the struct is missing: " + missing.join(", "));
      return Object.fromEntries(parts.map(c => [c.name, cast(o[c.name], c)]));
    }
    throw new Error("a struct argument must be a JSON list or object");
  }
  if (v === undefined || v === null) throw new Error(`an argument of type ${t} is missing`);
  if (/^u?int/.test(t)) return BigInt(v);
  if (t === "bool") return v === true || v === "true";
  if (t === "address") return getAddress((/^(wallet|safe|me)$/i.test(String(v).trim()) ? WALLET : String(v)).toLowerCase());
  return v;
}

/** A signature a model wrote → an ABI item. `view` = add it when the model left the mutability out. */
export function item(signature, view = false) {
  let sig = String(signature).trim();
  if (!sig.startsWith("function ")) sig = "function " + sig;
  if (view && !/\b(view|pure|payable|nonpayable)\b/.test(sig)) sig = sig.replace(/\)\s*(returns|$)/, ") view $1");
  return parseAbiItem(sig);
}

/** Give the wallet an ERC-20 balance by finding where the token keeps balances. → true when it worked. */
export async function give(fork, token, amount) {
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
export async function simulate(fork, { calls = [], give: gifts = {}, reads = [] }) {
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
        to = cast(c.to, "address");
        if (c.signature) {
          const it = item(c.signature);
          data = encodeFunctionData({ abi: [it], functionName: it.name, args: it.inputs.map((x, i) => cast((c.args || [])[i], x)) });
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
      // anvil's own estimate can fall short (a vault that books interest first uses more gas a block later), and the
      // call then "fails when sent" though it is right. Give it room, as the test wallet does.
      const est = await fork.call("eth_estimateGas", [{ from: WALLET, to, data, value }]).catch(() => null);
      const gasLimit = est ? { gas: toHex((BigInt(est) * 2n)) } : {};
      const hash = await fork.call("eth_sendTransaction", [{ from: WALLET, to, data, value, ...gasLimit }]);
      const r = await fork.pub.waitForTransactionReceipt({ hash });
      if (r.status !== "success") {
        out.push(`Call ${n} (${label}) FAILS when sent.`);
        failed = true;
        break;
      }
      gas += r.gasUsed * (r.effectiveGasPrice ?? 0n); // the wallet pays no gas for itself: leave it out
      out.push(`Call ${n} (${label}): works.`);
      const wait = Math.min(Number(c.wait) || 0, 400 * 86400);
      if (wait > 0) {
        await fork.call("evm_increaseTime", [toHex(Math.round(wait))]);
        await fork.call("evm_mine");
        out.push(`  (${Math.round(wait)} seconds pass)`);
      }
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
    for (const r of Array.isArray(reads) ? reads.slice(0, 8) : []) {
      try {
        const it = item(r.signature, true);
        const v = await fork.pub.readContract({ address: cast(r.address, "address"), abi: [it], functionName: it.name, args: it.inputs.map((x, i) => cast((r.args || [])[i], x)) });
        out.push(`Afterwards ${it.name}(${(r.args || []).join(", ")}) = ${JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)).slice(0, 600)}`);
      } catch (e) {
        out.push(`Afterwards ${String(r.signature).slice(0, 60)}: failed: ${short(e)}`);
      }
    }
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

/**
 * Use the built app the way a person would, in the test wallet: type, press, read the page.
 * { give?: { token: "whole coins" }, steps: [{ type: name, text } | { press: name } | { wait: seconds } | { cancel: true|false }] }
 */
export async function useApp(dist, chainId, { give: gifts = {}, steps = [] } = {}) {
  if (!dist) return "Failed: there is no built app yet.";
  if (!Array.isArray(steps) || !steps.length) return "Failed: give `steps`, e.g. [{\"type\":\"amount\",\"text\":\"100\"},{\"press\":\"deposit\"}].";
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const fork = await startFork(chainId);
  const out = [];
  let w;
  try {
    await fork.call("anvil_setBalance", [WALLET, toHex(parseEther("10"))]);
    out.push("The test wallet starts with 10 ETH" + (Object.keys(gifts).length ? " and:" : "."));
    for (const [t, whole] of Object.entries(gifts)) {
      const token = getAddress(String(t).toLowerCase());
      const c = await coin(fork, token);
      const ok = await give(fork, token, parseUnits(String(whole), c.decimals));
      out.push(ok ? `  ${whole} ${c.symbol}` : `  (could not give ${c.symbol})`);
    }
    w = await open({ dist, fork, safe: WALLET });
    await sleep(8000);
    const $ = name => w.app.locator(`[data-test="${name}"]`).first();
    let last = new Map();
    // every named element: what it shows now. Only the lines that changed since the last look.
    const look = async () => {
      const now = await w.app.locator("[data-test]").evaluateAll(els => els.map(e => {
        const i = e.matches("input,textarea") ? e : null;
        const t = i ? `(input) "${i.value}"` : (e.innerText || "").replace(/\s+/g, " ").trim().slice(0, 160) || "(empty)";
        return [e.getAttribute("data-test"), t + (e.matches("button") && e.disabled ? "  [button is OFF]" : "")];
      }));
      const lines = [];
      for (const [k, v] of now) if (last.get(k) !== v) lines.push(`    ${k}: ${v}`);
      for (const k of last.keys()) if (!now.some(x => x[0] === k)) lines.push(`    ${k}: (gone from the page)`);
      last = new Map(now);
      return lines.length ? lines.join("\n") : "    (nothing on the page changed)";
    };
    out.push("The page when it opens:", await look());
    let n = 0;
    for (const st of steps.slice(0, 12)) {
      n++;
      if (st.type !== undefined) {
        const box = w.app.locator(`input[data-test="${st.type}"], [data-test="${st.type}"] input, textarea[data-test="${st.type}"]`).first();
        const err = await box.fill(String(st.text ?? ""), { timeout: 4000 }).then(() => null, e => e);
        const inputs = err ? await w.app.locator("input[data-test], textarea[data-test], [data-test] input").evaluateAll(els => els.map(e => e.getAttribute("data-test") || e.closest("[data-test]")?.getAttribute("data-test"))) : [];
        out.push(err ? `${n}. type into ${st.type}: there is no input with data-test="${st.type}" on the page. The inputs are: ${[...new Set(inputs)].join(", ") || "(none)"}.` : `${n}. typed "${st.text ?? ""}" into ${st.type}.`);
        await sleep(1500);
      } else if (st.press !== undefined) {
        const b = $(st.press);
        if (!(await b.count())) { out.push(`${n}. press ${st.press}: nothing named "${st.press}" is on the page.`); continue; }
        if (await b.isDisabled().catch(() => false)) { out.push(`${n}. press ${st.press}: the button is OFF (disabled), so a user cannot press it here.`, await look()); continue; }
        const before = (await w.sent()).length;
        const err = await b.click({ timeout: 4000 }).then(() => null, e => e);
        if (err) { out.push(`${n}. press ${st.press}: could not be clicked (${String(err.message).split("\n")[0].slice(0, 120)}).`); continue; }
        let rec = null;
        for (let t = 0; t < 24 && !rec; t++) {
          await sleep(500);
          const s = await w.sent();
          if (s.length > before && (s[before].ok || s[before].error)) rec = s[before];
          else if (t === 5 && s.length === before) break; // 3 s and nothing went to the wallet
        }
        out.push(!rec ? `${n}. pressed ${st.press}: nothing was sent to the wallet (right for a button that only fills a box; wrong for one that should send).` : rec.ok ? `${n}. pressed ${st.press}: the wallet signed ${rec.txs.length} call${rec.txs.length > 1 ? "s as one batch" : ""} and it worked on chain.` : `${n}. pressed ${st.press}: the wallet was asked to sign ${rec.txs?.length ?? 0} call(s) and it FAILED: ${String(rec.error).slice(0, 300)}`);
        await sleep(3500);
      } else if (st.wait !== undefined) {
        const secs = Math.min(Number(st.wait) || 0, 400 * 86400);
        if (secs <= 120) {
          // a short wait is a real one: the app's own countdown runs on the browser's clock, not the chain's
          await sleep(secs * 1000);
          await fork.call("evm_mine");
          out.push(`${n}. ${secs} seconds pass (really waited: the page's clock and the chain's both moved).`);
        } else {
          await fork.call("evm_increaseTime", [secs]);
          await fork.call("evm_mine");
          out.push(`${n}. ${secs} seconds pass ON CHAIN ONLY (interest grows; a countdown on the page did not move).`);
          await sleep(4000);
        }
      } else if (st.cancel !== undefined) {
        await w.page.evaluate(v => (window.__reject = v), !!st.cancel);
        out.push(`${n}. from now the user ${st.cancel ? "CANCELS in the wallet" : "signs in the wallet again"}.`);
        continue;
      } else { out.push(`${n}. not a step: ${JSON.stringify(st).slice(0, 80)}. To type: {"type": "<data-test name of the input>", "text": "1.5"}. To press: {"press": "<name>"}.`); continue; }
      out.push(await look());
    }
    const errs = [...new Set(w.errors)].filter(e => !/useNativeCurrencyPrice/.test(e)).slice(0, 4);
    if (errs.length) out.push("Browser console errors:", ...errs.map(e => "  " + e.slice(0, 240)));
  } catch (e) {
    out.push("Failed: " + String(e.message).slice(0, 300));
  } finally {
    await w?.close();
    fork.stop();
  }
  return out.join("\n").slice(0, 9000);
}

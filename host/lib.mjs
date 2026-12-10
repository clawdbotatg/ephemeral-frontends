// The test wallet: builds one App.tsx on the kit, frames it the way Instant Wallet does (the Safe Apps protocol),
// and runs what it asks to sign on an anvil fork. Nothing here touches a real wallet.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createPublicClient, getAddress, isAddress, decodeFunctionData, decodeFunctionResult, multicall3Abi, encodeAbiParameters, erc20Abi, http as viemHttp, keccak256, pad, parseEther, toHex } from "viem";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const KIT = path.join(ROOT, "kit");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () =>
  new Promise(r => {
    const s = http.createServer().listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => r(p));
    });
  });

export function env(name) {
  if (process.env[name]) return process.env[name];
  const f = path.join(ROOT, ".env");
  const m = fs.existsSync(f) && fs.readFileSync(f, "utf8").match(new RegExp(`^${name}=(.*)$`, "m"));
  if (!m) throw new Error(`${name} is not set (put it in .env)`);
  return m[1].trim();
}

/** Put the kit and this App.tsx in a work folder, type-check, build. → { ok, errors, dist } */
// KIT=se2: the same job on Scaffold-ETH 2 (.se2, made by kit-se2/setup.sh). The model's file is app/page.tsx.
const SE2 = process.env.KIT === "se2" ? path.join(ROOT, ".se2") : null;
function buildSe2(appSource, { types = true } = {}) {
  fs.writeFileSync(path.join(SE2, "app/page.tsx"), appSource);
  fs.rmSync(path.join(SE2, "out"), { recursive: true, force: true });
  const bin = b => path.join(SE2, "node_modules/.bin", b);
  const tsc = !types ? { status: 0 } : spawnSync(bin("tsc"), ["--noEmit", "-p", ".", "--pretty", "false"], { cwd: SE2, encoding: "utf8" });
  if (types && tsc.status !== 0) return { ok: false, stage: "typecheck", errors: tscErrors(tsc.stdout + tsc.stderr) };
  const next = spawnSync(bin("next"), ["build"], { cwd: SE2, encoding: "utf8", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", ...(types ? {} : { NEXT_PUBLIC_IGNORE_BUILD_ERROR: "true" }) } });
  if (next.status !== 0) return { ok: false, stage: "build", errors: (next.stdout + next.stderr).trim().slice(-4000) };
  return { ok: true, dist: path.join(SE2, "out") };
}

// types: false skips the type check (the app still has to bundle)
export function build(appSource, work, { types = true } = {}) {
  if (SE2) return buildSe2(appSource, { types });
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  for (const f of ["src", "public", "index.html", "tsconfig.json", "vite.config.ts", "package.json"]) fs.cpSync(path.join(KIT, f), path.join(work, f), { recursive: true });
  fs.symlinkSync(path.join(KIT, "node_modules"), path.join(work, "node_modules"));
  fs.writeFileSync(path.join(work, "src/App.tsx"), appSource);
  const bin = b => path.join(KIT, "node_modules/.bin", b);
  const tsc = !types ? { status: 0 } : spawnSync(bin("tsc"), ["--noEmit", "-p", ".", "--pretty", "false"], { cwd: work, encoding: "utf8" });
  if (types && tsc.status !== 0) return { ok: false, stage: "typecheck", errors: tscErrors(tsc.stdout + tsc.stderr) };
  const vite = spawnSync(bin("vite"), ["build", "--logLevel", "error"], { cwd: work, encoding: "utf8" });
  if (vite.status !== 0) return { ok: false, stage: "build", errors: (vite.stdout + vite.stderr).trim().slice(0, 4000) };
  return { ok: true, dist: path.join(work, "dist") };
}

// One short line per error: tsc's nested "not assignable" trails run to pages and bury the fix.
function tscErrors(out) {
  const lines = out.trim().split("\n");
  const kept = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\S/.test(lines[i])) continue;
    const last = lines.slice(i + 1).findIndex(l => /^\S/.test(l));
    const tail = (last < 0 ? lines.slice(i + 1) : lines.slice(i + 1, i + 1 + last)).pop();
    kept.push(lines[i].slice(0, 400) + (tail ? "\n    " + tail.trim().slice(0, 300) : ""));
  }
  return kept.slice(0, 20).join("\n") + (kept.length > 20 ? `\n(${kept.length - 20} more)` : "");
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".webp": "image/webp", ".json": "application/json", ".woff2": "font/woff2", ".ico": "image/x-icon", ".png": "image/png", ".txt": "text/plain" };
function staticServer(dir) {
  return http.createServer((req, res) => {
    let f = path.join(dir, decodeURIComponent(new URL(req.url, "http://x").pathname));
    if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(dir, "index.html");
    res.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" }).end(fs.readFileSync(f));
  });
}

/** An anvil fork with free gas. → helpers to read it and to give the wallet coins. */
/** Where the chain is read from. Your own node first (RPC_URL_1, RPC_URL_8453 in .env), else Alchemy. */
export function nodeUrl(chainId) {
  const own = (() => { try { return env(`RPC_URL_${chainId}`); } catch { return null; } })();
  if (own) return own;
  const net = { 1: "eth-mainnet", 8453: "base-mainnet" }[chainId];
  if (!net) throw new Error(`no node for network ${chainId}: set RPC_URL_${chainId} in .env`);
  let key;
  try { key = env("ALCHEMY_API_KEY"); } catch { throw new Error(`No node for network ${chainId}. Put RPC_URL_${chainId}=http://your-node:8545 in .env (or ALCHEMY_API_KEY=...).`); }
  return `https://${net}.g.alchemy.com/v2/${key}`;
}

/** For a person, not a test: serve a built app framed in the test wallet. → { url, close } */
export async function serveWallet({ dist, fork, safe, port = 0 }) {
  const appSrv = staticServer(dist).listen(await freePort(), "127.0.0.1");
  const hostSrv = http.createServer((_, res) => res.writeHead(200, { "content-type": "text/html" }).end(HOST)).listen(port || (await freePort()), "127.0.0.1");
  await new Promise(r => hostSrv.once("listening", r));
  const q = new URLSearchParams({ rpc: fork.rpc, safe, chain: String(fork.chainId), app: `http://127.0.0.1:${appSrv.address().port}/` });
  return { url: `http://127.0.0.1:${hostSrv.address().port}/?${q}`, close: () => (appSrv.close(), hostSrv.close()) };
}

export async function startFork(chainId) {
  const url = nodeUrl(chainId);
  const port = await freePort();
  const rpc = `http://127.0.0.1:${port}`;
  const proc = spawn("anvil", ["--fork-url", url, "--port", String(port), "--base-fee", "0", "--gas-price", "0", "--auto-impersonate", "--silent"], { stdio: "ignore" });
  const call = async (method, params = []) => {
    const r = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then(r => r.json());
    if (r.error) throw new Error(r.error.message);
    return r.result;
  };
  for (let i = 0; ; i++) {
    try {
      await call("eth_chainId");
      break;
    } catch (e) {
      if (i > 100) throw new Error("anvil did not start");
      await sleep(200);
    }
  }
  const pub = createPublicClient({ transport: viemHttp(rpc) });
  const f = {
    rpc,
    chainId,
    call,
    pub,
    stop: () => proc.kill(),
    eth: a => pub.getBalance({ address: a }),
    erc20: (token, a) => pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [a] }),
    allowance: (token, owner, spender) => pub.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, spender] }),
    read: (address, abi, functionName, args = []) => pub.readContract({ address, abi, functionName, args }),
    setEth: (a, eth) => call("anvil_setBalance", [a, toHex(parseEther(eth))]),
    /** Set an ERC-20 balance by writing its storage (slot = where the token keeps balances; USDC: 9). */
    deal: (token, a, amount, slot = 9) => call("anvil_setStorageAt", [token, keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [a, BigInt(slot)])), pad(toHex(amount))]),
  };
  return f;
}

// The page that frames the app. It answers the Safe Apps SDK the way web/lib/safeapps.ts does in the wallet, and
// "signs" by running each call from the wallet's address on the fork: all of them or none.
const HOST = `<!doctype html><meta charset="utf-8"><title>test wallet</title>
<style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe id="app"></iframe><script>
const Q = new URLSearchParams(location.search), RPC = Q.get("rpc"), SAFE = Q.get("safe"), CHAIN = +Q.get("chain");
window.__sent = []; window.__reject = false; window.__bad = []; window.__multi = [];
const rpc = async (method, params = []) => {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then(r => r.json());
  if (r.error) throw new Error(r.error.message);
  return r.result;
};
const hex = /^0x[0-9a-fA-F]*$/;
async function send(txs) {
  const rec = { txs, ok: false, at: Date.now() };
  window.__sent.push(rec);
  try {
    if (window.__reject) throw new Error("User rejected the transaction");
    if (!Array.isArray(txs) || !txs.length) throw new Error("no transactions");
    for (const t of txs) {
      if (!/^0x[0-9a-fA-F]{40}$/.test(t.to || "")) throw new Error("bad 'to': " + t.to);
      if (!hex.test(t.data || "")) throw new Error("bad 'data' (must be hex, 0x for none): " + t.data);
      // wagmi's own senders (useWriteContract, on Scaffold-ETH) give hex; Safe{Wallet} takes both
      if (typeof t.value === "string" && /^0x[0-9a-fA-F]+$/.test(t.value)) t.value = BigInt(t.value).toString();
      if (t.value === undefined) t.value = "0";
      if (typeof t.value !== "string" || !/^\\d+$/.test(t.value)) throw new Error("bad 'value' (must be a decimal string of wei): " + String(t.value));
    }
    const snap = await rpc("evm_snapshot");
    const hashes = [];
    try {
      for (const t of txs) {
        const tx = { from: SAFE, to: t.to, data: t.data, value: "0x" + BigInt(t.value).toString(16) };
        try { await rpc("eth_call", [tx, "latest"]); } catch (e) { throw new Error("call " + (hashes.length + 1) + " of " + txs.length + " reverts: " + e.message); }
        // free gas, said out loud: anvil's defaults price it and an exact balance can't pay
        const fee = { maxFeePerGas: "0x0", maxPriorityFeePerGas: "0x0" };
        const gas = "0x" + ((BigInt(await rpc("eth_estimateGas", [{ ...tx, ...fee }])) * 2n)).toString(16);
        const h = await rpc("eth_sendTransaction", [{ ...tx, ...fee, gas }]);
        let r = null;
        for (let i = 0; i < 50 && !r; i++) { r = await rpc("eth_getTransactionReceipt", [h]); if (!r) await new Promise(x => setTimeout(x, 100)); }
        if (!r || r.status !== "0x1") throw new Error("call " + (hashes.length + 1) + " of " + txs.length + " reverted");
        hashes.push(h);
      }
    } catch (e) { await rpc("evm_revert", [snap]); throw e; }
    rec.ok = true; rec.hash = hashes[hashes.length - 1];
    return { safeTxHash: rec.hash };
  } catch (e) { rec.error = e.message; throw e; }
}
const handlers = {
  getSafeInfo: () => ({ safeAddress: SAFE, chainId: CHAIN, threshold: 1, owners: [SAFE], isReadOnly: false, nonce: 0, implementation: SAFE, modules: [], fallbackHandler: null, guard: null, version: "1.4.1" }),
  getChainInfo: () => ({ chainName: CHAIN === 1 ? "Ethereum" : "Base", chainId: String(CHAIN), shortName: CHAIN === 1 ? "eth" : "base", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18, logoUri: "" }, blockExplorerUriTemplate: { address: "", txHash: "", api: "" } }),
  getEnvironmentInfo: () => ({ origin: location.origin }),
  getCurrentTheme: () => ({ darkMode: false }),
  getSafeBalances: () => ({ fiatTotal: "0", items: [] }),
  wallet_getPermissions: () => [],
  wallet_requestPermissions: () => [],
  requestAddressBook: () => [],
  // reads that fail are kept: a wrong address or a function that is not there shows up here
  rpcCall: async p => {
    if (p.call !== "eth_call") return rpc(p.call, p.params);
    const t = p.params[0] || {}, note = why => window.__bad.push({ to: t.to, selector: String(t.data || "").slice(0, 10), why });
    let r;
    try { r = await rpc(p.call, p.params); } catch (e) { note("reverts: " + e.message); throw e; }
    // wagmi bundles reads into one Multicall3 call: kept whole, taken apart in smoke()
    if (String(t.to).toLowerCase() === "0xca11bde05977b3631167028862be2a173976ca11") window.__multi.push({ data: t.data, result: r });
    else if (r === "0x") note((await rpc("eth_getCode", [t.to, "latest"])) === "0x" ? "there is no contract at this address on this network" : "returned nothing: this contract has no such function");
    return r;
  },
  getTxBySafeTxHash: p => ({ txStatus: "SUCCESS", txHash: p.safeTxHash, safeTxHash: p.safeTxHash }),
  sendTransactions: p => send(p.txs),
  signMessage: () => { throw new Error("signing messages is not supported in the test wallet"); },
  signTypedMessage: () => { throw new Error("signing messages is not supported in the test wallet"); },
};
const frame = document.getElementById("app");
addEventListener("message", async e => {
  if (e.source !== frame.contentWindow) return;
  const d = e.data;
  if (!d || !d.method || d.id === undefined) return;
  const reply = m => frame.contentWindow.postMessage({ id: d.id, version: "1.18.0", ...m }, "*");
  try {
    if (!handlers[d.method]) throw new Error("unknown method " + d.method);
    reply({ success: true, data: await handlers[d.method](d.params || {}) });
  } catch (err) { reply({ success: false, error: err.message }); }
});
frame.src = Q.get("app");
</script>`;

function findChrome() {
  const dir = path.join(process.env.HOME, "Library/Caches/ms-playwright");
  if (!fs.existsSync(dir)) return undefined;
  for (const d of fs.readdirSync(dir).filter(d => d.startsWith("chromium_headless_shell-")).sort().reverse())
    for (const sub of fs.readdirSync(path.join(dir, d))) {
      const exe = ["headless_shell", "chrome-headless-shell"].map(n => path.join(dir, d, sub, n)).find(fs.existsSync);
      if (exe) return exe;
    }
  return undefined; // playwright's own (npx playwright install chromium)
}

/** Serve the built app, open it framed in the test wallet. */
export async function open({ dist, fork, safe }) {
  const appSrv = staticServer(dist).listen(await freePort(), "127.0.0.1");
  const hostSrv = http.createServer((_, res) => res.writeHead(200, { "content-type": "text/html" }).end(HOST)).listen(await freePort(), "127.0.0.1");
  const exe = process.env.CHROME || findChrome();
  const browser = await chromium.launch({ executablePath: exe });
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const errors = [];
  const external = new Set();
  page.on("pageerror", e => errors.push(String(e.message).slice(0, 300)));
  page.on("console", m => m.type() === "error" && errors.push(m.text().slice(0, 300)));
  page.on("request", r => {
    const h = new URL(r.url()).hostname;
    if (h !== "127.0.0.1" && h !== "localhost") external.add(h);
  });
  const q = new URLSearchParams({ rpc: fork.rpc, safe, chain: String(fork.chainId), app: `http://127.0.0.1:${appSrv.address().port}/` });
  await page.goto(`http://127.0.0.1:${hostSrv.address().port}/?${q}`);
  return {
    page,
    app: page.frameLocator("#app"),
    errors,
    external,
    sent: () => page.evaluate(() => window.__sent),
    bad: () => page.evaluate(() => window.__bad),
    multi: () => page.evaluate(() => window.__multi),
    close: async () => {
      await browser.close();
      appSrv.close();
      hostSrv.close();
    },
  };
}

/** Run a task's check against one App.tsx. → { build, steps: [{ name, ok, why }], errors, external } */
export async function grade(taskId, appSource, work, opts) {
  const b = build(appSource, work, opts);
  if (!b.ok) return { build: b, steps: [], passed: 0, total: 0 };
  const task = await import(path.join(ROOT, "tasks", taskId, "check.mjs"));
  const safe = "0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe";
  const fork = await startFork(task.chain);
  let w;
  const steps = [];
  try {
    await fork.setEth(safe, "0");
    await task.setup?.({ fork, safe });
    w = await open({ dist: b.dist, fork, safe });
    const T = 15000;
    const $ = name => w.app.locator(`[data-test="${name}"]`).first();
    const c = {
      fork,
      safe,
      $,
      app: w.app,
      page: w.page,
      // the name may sit on the input or on a wrapper around it
      fill: (name, v) => w.app.locator(`input[data-test="${name}"], [data-test="${name}"] input`).first().fill(String(v), { timeout: T }),
      /** A click that gives up fast: for buttons that should be off. */
      poke: name => $(name).click({ timeout: 2000 }).catch(() => {}),
      click: name => $(name).click({ timeout: T }),
      text: name => $(name).innerText({ timeout: T }),
      reject: on => w.page.evaluate(v => (window.__reject = v), on),
      sent: w.sent,
      /** Do something, then wait for the app to ask the wallet for one transaction. Returns it; throws if none came or it failed. */
      async tx(act, what = "that") {
        const before = (await w.sent()).length;
        await act();
        for (let t = 0; t < 60; t++) {
          const s = await w.sent();
          if (s.length > before && (s[before].ok || s[before].error)) {
            if (!s[before].ok) throw new Error(`After ${what}, the app asked the wallet to sign, but it failed: ${s[before].error}`);
            return s[before];
          }
          await sleep(500);
        }
        throw new Error(`After ${what}, the app never asked the wallet to sign anything (waited 30 s).`);
      },
      /** Do something that must NOT reach the wallet. */
      async noTx(act, what = "that") {
        const before = (await w.sent()).length;
        await act();
        await sleep(2500);
        if ((await w.sent()).length > before) throw new Error(`After ${what}, the app asked the wallet to sign. It should have stopped the user first.`);
      },
      /** The element's text must come to show this number (the first number in it), within tol. Waits for the app to refresh. */
      async shows(name, want, tol = 0.01, wait = 20000) {
        let got = "(nothing)";
        for (const end = Date.now() + wait; Date.now() < end; await sleep(500)) {
          got = await $(name).innerText({ timeout: 1000 }).catch(() => "(not on the page)");
          const m = got.replace(/,/g, "").match(/-?\d+(\.\d+)?/);
          if (m && Math.abs(Number(m[0]) - want) <= tol) return;
        }
        throw new Error(`"${name}" should show ${want}. It shows: ${got.slice(0, 80)}`);
      },
      ok(cond, why) {
        if (!cond) throw new Error(why);
      },
      near(got, want, tol, what) {
        const d = got > want ? got - want : want - got;
        if (d > tol) throw new Error(`${what}: expected ${want}, got ${got}`);
      },
      async step(name, fn) {
        try {
          await fn();
          steps.push({ name, ok: true });
        } catch (e) {
          steps.push({ name, ok: false, why: String(e.message).split("\nCall log")[0].slice(0, 400) });
        }
      },
    };
    await task.steps(c);
  } catch (e) {
    steps.push({ name: "the check itself", ok: false, why: String(e.message).slice(0, 400) });
  } finally {
    const out = { build: b, steps, passed: steps.filter(s => s.ok).length, total: steps.length, errors: w ? [...new Set(w.errors)].slice(0, 10) : [], external: w ? [...w.external] : [] };
    await w?.close();
    fork.stop();
    return out;
  }
}

/** No task check: open the app in the test wallet and say what plainly does not work. → { build, problems: [text] } */
export async function smoke(appSource, work, chainId, opts) {
  const b = build(appSource, work, opts);
  if (!b.ok) return { build: b, problems: [] };
  const safe = "0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe";
  const fork = await startFork(chainId);
  let w;
  const problems = [];
  let page = "";
  try {
    await fork.setEth(safe, "1");
    // every address written in the code: spelled right, and a contract is there
    for (const a of new Set(appSource.match(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g) || [])) {
      if (/^0x(0{40}|[eE]{40})$/.test(a)) continue; // "nobody" and "ETH": not contracts, and not mistakes
      if (a !== a.toLowerCase() && !isAddress(a)) problems.push(`Address ${a} in the code is not a real address (its checksum is wrong, so it was mistyped or made up). Reads from it fail without a word.`);
      else if (((await fork.pub.getCode({ address: getAddress(a.toLowerCase()) })) ?? "0x") === "0x") problems.push(`Address ${a} in the code has no contract on this network.`);
    }
    // an ABI written as plain strings and never parsed: every encode with it throws when the button is pressed
    for (const m of appSource.matchAll(/(\w+)\s*=\s*\[\s*"(?:function|event|error) /g)) problems.push(`\`${m[1]}\` is a list of plain strings, not an ABI: wrap it, \`${m[1]} = parseAbi([...])\` (from viem). As written every call with it throws.`);
    w = await open({ dist: b.dist, fork, safe });
    await sleep(9000);
    const seen = new Set();
    const bad = await w.bad();
    for (const m of await w.multi()) {
      try {
        const calls = decodeFunctionData({ abi: multicall3Abi, data: m.data }).args[0];
        const outs = decodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", data: m.result });
        for (let i = 0; i < calls.length; i++) {
          const to = calls[i].target, selector = calls[i].callData.slice(0, 10);
          if (!outs[i].success) bad.push({ to, selector, why: "reverts" });
          else if (outs[i].returnData === "0x") bad.push({ to, selector, why: ((await fork.pub.getCode({ address: to })) ?? "0x") === "0x" ? "there is no contract at this address on this network" : "returned nothing: this contract has no such function" });
        }
      } catch {}
    }
    for (const r of bad) {
      const k = r.to + r.selector;
      if (seen.has(k)) continue;
      // Scaffold-ETH reads things of its own in the background (the ETH price pair, an ENS resolver). A failed
      // read of an address the app's file never names is not the app's: saying so cost two rounds every run.
      if (SE2 && !appSource.toLowerCase().includes(String(r.to).toLowerCase())) continue;
      seen.add(k);
      problems.push(`A read failed: contract ${r.to}, function selector ${r.selector}: ${r.why.slice(0, 200)}` + (/^reverts/.test(r.why) ? " (if the notes say this read reverts when there is nothing to return, that is fine as long as the app shows an empty state)" : ""));
    }
    // Scaffold-ETH looks up the ETH price in the background; when that fails it is not the app's fault
    for (const e of [...new Set(w.errors)].filter(e => !/useNativeCurrencyPrice/.test(e)).slice(0, 6)) problems.push("Browser console error: " + e);
    // a host the library names (Morpho's API) is allowed: the notes told the model to call it
    const lib = path.join(ROOT, "library");
    const known = fs.existsSync(lib) ? fs.readdirSync(lib).map(f => fs.readFileSync(path.join(lib, f), "utf8")).join("\n") : "";
    for (const h of w.external) if (!known.includes("https://" + h)) problems.push(`The app talked to ${h}. It may only talk to the wallet.`);
    if (!(await w.app.locator("[data-test]").count())) problems.push("Nothing with a data-test name is on the page after 9 s.");
    // what a person would see: the model checks its own numbers against a wallet it knows (1 ETH, nothing else)
    page = (await w.app.locator("body").innerText({ timeout: 3000 }).catch(() => "")).replace(/\n{2,}/g, "\n").trim().slice(0, 1500);
  } catch (e) {
    problems.push("The app did not open: " + String(e.message).slice(0, 300));
  } finally {
    await w?.close();
    fork.stop();
  }
  return { build: b, problems, page };
}

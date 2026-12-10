#!/usr/bin/env node
// Say what you want. The local model builds it.
//   node make.mjs "I want to stake ETH with Rocket Pool"      build it (Ethereum; say "on Base" for Base)
//   node make.mjs --open <name>                               open one you made, in a test wallet
//   node make.mjs --check                                     what is missing on this machine
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { erc20Abi, parseEther, parseUnits, toHex } from "viem";
import { ROOT, nodeUrl, serveWallet, startFork } from "./host/lib.mjs";
import { WALLET, give } from "./host/tools.mjs";

const args = process.argv.slice(2);
const made = n => path.join(ROOT, "made", n);

// Open one in the browser, in a test wallet on a private copy of the chain: 10 ETH and 1000 of each coin it uses.
// Nothing it signs is real.
const COINS = { 1: { USDC: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", USDT: "0xdAC17F958D2ee523a2206206994597C13D831ec7", DAI: "0x6B175474E89094C44Da98b954EedeAC495271d0F", USDS: "0xdC035D45d973E3EC169d2276DDab16f1e407384F" }, 8453: { USDC: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" } };
async function show(name) {
  const dir = path.join(made(name), "site");
  if (!fs.existsSync(dir)) { console.error("made/ has:", fs.existsSync(made("")) ? fs.readdirSync(made("")).join(", ") : "(nothing yet)"); process.exit(1); }
  const { chain } = JSON.parse(fs.readFileSync(path.join(made(name), "made.json"), "utf8"));
  const code = fs.readFileSync(path.join(made(name), "page.tsx"), "utf8").toLowerCase();
  const fork = await startFork(chain);
  await fork.call("anvil_setBalance", [WALLET, toHex(parseEther("10"))]);
  const got = ["10 ETH"];
  for (const [sym, a] of Object.entries(COINS[chain] || {})) if (code.includes(a.toLowerCase())) {
    const d = await fork.pub.readContract({ address: a, abi: erc20Abi, functionName: "decimals" });
    if (await give(fork, a, parseUnits("1000", d))) got.push("1000 " + sym);
  }
  const w = await serveWallet({ dist: dir, fork, safe: WALLET, port: Number(process.env.PORT || 4010) });
  console.log(`Open: ${w.url}\nTest wallet with ${got.join(", ")}, on a private copy of ${chain === 1 ? "Ethereum" : "Base"}. Nothing is real. Ctrl-C to stop.`);
  if (!args.includes("--no-browser")) spawn(process.platform === "darwin" ? "open" : "xdg-open", [w.url], { stdio: "ignore", detached: true }).unref();
  process.on("SIGINT", () => { w.close(); fork.stop(); process.exit(0); });
}

// What is missing on this machine, each with the one thing to do about it.
async function check(chain = 1) {
  const bad = [];
  const has = c => spawnSync("sh", ["-c", `command -v ${c}`]).status === 0;
  if (!has("anvil")) bad.push("anvil is not installed:  curl -L https://foundry.paradigm.xyz | bash && foundryup");
  if (!has("duckdb")) bad.push("duckdb is not installed:  brew install duckdb");
  if (!fs.existsSync(path.join(ROOT, "node_modules/viem"))) bad.push("packages are not installed:  npm run setup");
  if (!fs.existsSync(path.join(ROOT, ".se2/node_modules/.bin/next"))) bad.push("Scaffold-ETH is not set up:  kit-se2/setup.sh   (once, 5 minutes)");
  if (!fs.existsSync(path.join(process.env.IW_ABIS || path.join(process.env.HOME, ".iw-abis"), "abis.duckdb"))) bad.push("no local contract list:  abis/pull.sh   (once, about an hour, 11 GB)");
  try {
    const u = nodeUrl(chain);
    const r = await fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}', signal: AbortSignal.timeout(5000) }).then(r => r.json());
    if (Number(r.result) !== chain) bad.push(`the node for network ${chain} answers as network ${Number(r.result)}: check RPC_URL_${chain} in .env`);
  } catch (e) { bad.push(/RPC_URL/.test(e.message) ? e.message : `the node for network ${chain} does not answer: check RPC_URL_${chain} in .env`); }
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, "models.json"), "utf8"))[model];
  if (!m) bad.push(`models.json has no "${model}"`);
  else if (!(await fetch(m.url + "/models", { signal: AbortSignal.timeout(5000) }).then(r => r.ok, () => false))) bad.push(`the model does not answer at ${m.url}: start llama-server (README, "The model")`);
  return bad;
}
const model = (args.find(a => a.startsWith("--model=")) || "--model=qwen4").slice(8);

if (args[0] === "--check") {
  const bad = await check();
  console.log(bad.length ? bad.map(b => "✗ " + b).join("\n") : "Ready.");
  process.exit(bad.length ? 1 : 0);
} else if (args[0] === "--open") {
  await show(args[1] || "");
} else {
  const ask = args.filter(a => !a.startsWith("--")).join(" ").trim();
  if (!ask) { console.error('node make.mjs "what you want"'); process.exit(1); }
  const chain = /\bbase\b/i.test(ask) ? 8453 : 1;
  const name = ask.toLowerCase().replace(/^i (want|would like|need) to /, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  const bad = await check(chain);
  if (bad.length) { console.error(bad.map(b => "✗ " + b).join("\n")); process.exit(1); }
  const task = "made-" + name;
  const dir = path.join(ROOT, "tasks", task);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "ask.md"), ask + (chain === 1 && !/ethereum|mainnet/i.test(ask) ? " On Ethereum." : "") + "\n");
  fs.writeFileSync(path.join(dir, "check.mjs"), `export const chain = ${chain};\nexport async function steps() {}\n`); // nobody wrote a test: the model tests its own app
  console.log(`Building "${ask}" on ${chain === 1 ? "Ethereum" : "Base"}. About 10 minutes.`);
  const r = spawnSync("node", ["run.mjs", task, "--model", model, "--with", "kit,skills,tools,abis,sim,library,split,edits,selftest,ask", "--repair", "0", "--think", "4000", "--types", "2"], { cwd: ROOT, stdio: "inherit", env: { ...process.env, KIT: "se2" } });
  const out = path.join(ROOT, ".se2/out");
  if (r.status !== 0 || !fs.existsSync(path.join(out, "index.html"))) { console.error("It did not build. The log is in runs/."); process.exit(1); }
  fs.rmSync(made(name), { recursive: true, force: true });
  fs.cpSync(out, path.join(made(name), "site"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, ".se2/app/page.tsx"), path.join(made(name), "page.tsx"));
  fs.writeFileSync(path.join(made(name), "made.json"), JSON.stringify({ ask, chain, model, at: new Date().toISOString() }, null, 2));
  console.log(`\nDone: made/${name}/ (page.tsx is the code). Open it again: node make.mjs --open ${name}\n`);
  await show(name);
}

#!/usr/bin/env node
// Say what you want. The local model builds it.
//   node make.mjs "I want to stake ETH with Rocket Pool"      build it (Ethereum; say "on Base" for Base)
//   node make.mjs --open <name>                               serve one you made: http://localhost:4010
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { ROOT } from "./host/lib.mjs";

const args = process.argv.slice(2);
const made = n => path.join(ROOT, "made", n);

if (args[0] === "--open") {
  const dir = path.join(made(args[1] || ""), "site");
  if (!fs.existsSync(dir)) { console.error("made/ has:", fs.existsSync(made("")) ? fs.readdirSync(made("")).join(", ") : "(nothing yet)"); process.exit(1); }
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2" };
  const port = Number(process.env.PORT || 4010);
  http.createServer((q, r) => {
    let f = path.join(dir, decodeURIComponent(new URL(q.url, "http://x").pathname));
    if (!f.startsWith(dir)) return r.writeHead(403).end();
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, "index.html");
    if (!fs.existsSync(f)) return r.writeHead(404).end("not found");
    // the wallet frames the app from another origin and reads manifest.json
    r.writeHead(200, { "content-type": types[path.extname(f)] || "application/octet-stream", "access-control-allow-origin": "*" }).end(fs.readFileSync(f));
  }).listen(port, () => console.log(`http://localhost:${port}  — add this URL as a custom Safe app in your wallet`));
} else {
  const ask = args.filter(a => !a.startsWith("--")).join(" ").trim();
  if (!ask) { console.error('node make.mjs "what you want"'); process.exit(1); }
  const chain = /\bbase\b/i.test(ask) ? 8453 : 1;
  const name = ask.toLowerCase().replace(/^i (want|would like|need) to /, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  const task = "made-" + name;
  const dir = path.join(ROOT, "tasks", task);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "ask.md"), ask + (chain === 1 && !/ethereum|mainnet/i.test(ask) ? " On Ethereum." : "") + "\n");
  fs.writeFileSync(path.join(dir, "check.mjs"), `export const chain = ${chain};\nexport async function steps() {}\n`); // nobody wrote a test: the model tests its own app
  console.log(`Building "${ask}" on ${chain === 1 ? "Ethereum" : "Base"}. About 10 minutes.`);
  const model = (args.find(a => a.startsWith("--model=")) || "--model=qwen4").slice(8);
  const r = spawnSync("node", ["run.mjs", task, "--model", model, "--with", "kit,skills,tools,abis,sim,library,split,edits,selftest,ask", "--repair", "0", "--think", "4000", "--types", "2"], { cwd: ROOT, stdio: "inherit", env: { ...process.env, KIT: "se2" } });
  const out = path.join(ROOT, ".se2/out");
  if (r.status !== 0 || !fs.existsSync(path.join(out, "index.html"))) { console.error("It did not build. The log is in runs/."); process.exit(1); }
  fs.rmSync(made(name), { recursive: true, force: true });
  fs.cpSync(out, path.join(made(name), "site"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, ".se2/app/page.tsx"), path.join(made(name), "page.tsx"));
  console.log(`\nDone: made/${name}/ (page.tsx is the code)\nLook at it: node make.mjs --open ${name}`);
}

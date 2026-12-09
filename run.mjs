#!/usr/bin/env node
// One task, one model: ask for App.tsx, fix it until it type-checks, try it in the test wallet, tell the model what
// went wrong, try again. Everything is kept in runs/.
//   node run.mjs <task> --model qwen4 [--with kit,facts,skills] [--fix 4] [--repair 2]
//   node run.mjs <task> --app file.tsx --as fable [--with kit]     grade a file someone else wrote
//   node run.mjs <task> --prompt [--with kit]                       print what the model is told
import fs from "node:fs";
import path from "node:path";
import { ROOT, grade, build, smoke, startFork } from "./host/lib.mjs";
import { getAddress } from "viem";
import { describe, haveAbis } from "./abis/lookup.mjs";
import { Agent, fetch as longFetch } from "undici";
import { simulate, lookup, item, cast } from "./host/tools.mjs";

// A local model can read the prompt for many minutes before its first byte: no timeouts.
const patient = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

const args = process.argv.slice(2);
const task = args[0];
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : true;
};
if (!task || !fs.existsSync(path.join(ROOT, "tasks", task, "task.md"))) {
  console.error("usage: node run.mjs <task> --model <name> [--with kit,facts,skills]\ntasks: " + fs.readdirSync(path.join(ROOT, "tasks")).join(", "));
  process.exit(2);
}
const withs = String(opt("with", "") || "").split(",").filter(Boolean).sort();
const SE2 = process.env.KIT === "se2"; // the same job on Scaffold-ETH 2
const level = (SE2 ? "se2:" : "") + (withs.join("+") || "bare");
const read = f => fs.readFileSync(path.join(ROOT, f), "utf8").trim();

// What each --with adds to the prompt.
// ethskills: our own fresh copy of the repo behind ethskills.com (npm run skills updates it)
const SKILLS_DIR = process.env.ETHSKILLS || path.join(ROOT, ".ethskills");
const SKILLS = ["frontend-ux", "frontend-playbook", "building-blocks", "addresses", "wallets"];
const context = {
  kit: () => read(SE2 ? "KIT-SE2.md" : "KIT.md"),
  facts: () => (fs.existsSync(path.join(ROOT, "tasks", task, "facts.md")) ? "# Facts for this app (checked on chain)\n\n" + read(`tasks/${task}/facts.md`) : ""),
  abis: () => "", // with tools: the abi tool, from the local Sourcify copy
  tools: () => "", // not words: a tool to read the chain, and a trial run in the wallet before the test
  sim: () => "", // with tools: try a transaction from the test wallet and see what moves
  library: () => "", // with tools: look a protocol up by name in library/
  skills: () => SKILLS.map(s => `# ethskills: ${s}\n\n` + fs.readFileSync(path.join(SKILLS_DIR, s, "SKILL.md"), "utf8").trim()).join("\n\n"),
};
if (withs.includes("skills") && !fs.existsSync(SKILLS_DIR)) throw new Error("no ethskills copy: npm run skills");
for (const w of withs) if (!context[w]) throw new Error(`--with ${w}: unknown (kit, facts, skills, tools, abis, sim, library)`);
const SIM = withs.includes("sim"), LIBRARY = withs.includes("library");
const TOOLS = withs.includes("tools") || withs.includes("abis") || SIM || LIBRARY;
const chainId = (await import(path.join(ROOT, "tasks", task, "check.mjs"))).chain;
const system = read(SE2 ? "CONTRACT-SE2.md" : "CONTRACT.md") + (TOOLS ? ("\n\n" + read("TOOLS.md") + (withs.includes("abis") ? "\n\nYou also have an `abi` tool: give it an address and it lists the contract's name and functions. Use it instead of guessing a function's name or its arguments. It does not find addresses: get those from a contract that knows them." : "") + (SIM ? "\n\n" + read("TOOLS-SIM.md") : "") + (LIBRARY ? "\n\n" + read("TOOLS-LIBRARY.md") : "")).replace("{chain}", { 1: "Ethereum mainnet", 8453: "Base" }[chainId]) : "");
const user = [...withs.map(w => context[w]()).filter(Boolean), "# The app to build\n\n" + read(`tasks/${task}/task.md`)].join("\n\n---\n\n");

if (opt("prompt")) {
  console.log(system + "\n\n---\n\n" + user);
  process.exit(0);
}

const who = opt("as") || opt("model");
if (!who || who === true) throw new Error("--model <name> or --app <file> --as <name>");
const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const out = path.join(ROOT, "runs", who, level, task, stamp);
const work = path.join(ROOT, ".work", `${who}-${level}-${task}`);
fs.mkdirSync(out, { recursive: true });
const save = (name, data) => fs.writeFileSync(path.join(out, name), typeof data === "string" ? data : JSON.stringify(data, null, 2));
const line = r => (r.build.ok ? `${r.passed}/${r.total} steps` : `does not ${r.build.stage}`);
const show = r => {
  if (!r.build.ok) console.log(r.build.errors);
  for (const s of r.steps) console.log(`  ${s.ok ? "PASS" : "FAIL"} ${s.name}${s.ok ? "" : "\n       " + s.why}`);
  if (r.errors?.length) console.log("  console errors:\n    " + r.errors.join("\n    "));
  if (r.external?.length) console.log("  talked to: " + r.external.join(", "));
};

// Grade a file someone else wrote.
if (opt("app")) {
  const src = fs.readFileSync(opt("app"), "utf8");
  const r = await grade(task, src, work);
  save("App.tsx", src);
  save("result.json", { who, level, task, at: stamp, rounds: 1, final: r, tries: [{ kind: "given", result: r }] });
  console.log(`${who} · ${level} · ${task}: ${line(r)}`);
  show(r);
  process.exit(r.build.ok && r.passed === r.total ? 0 : 1);
}

// Ask a model.
const m = JSON.parse(read("models.json"))[who];
if (!m) throw new Error(`models.json has no "${who}"`);
const READ = { type: "function", function: { name: "read", description: "Call a view function on a contract on the live chain and get the decoded answer. Also tells you when there is no contract at the address or the function is not there.", parameters: { type: "object", properties: { address: { type: "string" }, signature: { type: "string", description: "Solidity signature with return types, e.g. function balanceOf(address) view returns (uint256)" }, args: { type: "array", items: { type: "string" }, description: "arguments as strings, in order" } }, required: ["address", "signature"] } } };
const ABI = { type: "function", function: { name: "abi", description: "The name and every function of a verified contract at an address, with argument and return types. Follows proxies. Use it before calling a contract.", parameters: { type: "object", properties: { address: { type: "string" } }, required: ["address"] } } };
const SIMULATE = { type: "function", function: { name: "simulate", description: "Send transactions from the test wallet on a copy of the chain, in order, and see whether each works and what tokens and ETH the wallet gained or lost. Nothing is kept. Use it to check every transaction your app will send.", parameters: { type: "object", properties: { calls: { type: "array", items: { type: "object", properties: { to: { type: "string" }, signature: { type: "string", description: "e.g. function deposit(uint256 assets, address receiver) returns (uint256). Leave out for a plain ETH transfer." }, args: { type: "array", items: { type: "string" } }, value: { type: "string", description: "ETH to send with the call, in wei" } }, required: ["to"] } }, give: { type: "object", description: "ERC-20 tokens the wallet should hold first: token address -> whole coins, e.g. {\"0xA0b8...\": \"1000\"}. The wallet always has 10 ETH.", additionalProperties: { type: "string" } } }, required: ["calls"] } } };
const LOOKUP = { type: "function", function: { name: "lookup", description: "Search the local library of checked notes on protocols and tokens: addresses, functions, units, traps. Give a few words, e.g. 'aave usdc supply' or 'ens register'.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } };
const ABIS = withs.includes("abis");
const toolList = [READ, ...(ABIS ? [ABI] : []), ...(SIM ? [SIMULATE] : []), ...(LIBRARY ? [LOOKUP] : [])];
const seen = new Map(); // the same call asked again: say so, a small model can loop on one read
if (ABIS && !haveAbis()) throw new Error("no local ABIs: abis/pull.sh");
async function runAbi({ address }) {
  try {
    toolFork ??= await startFork(chainId);
    const to = getAddress(String(address).toLowerCase());
    if (((await toolFork.pub.getCode({ address: to })) ?? "0x") === "0x") return "There is no contract at this address on this network.";
    return await describe(chainId, to, toolFork.pub);
  } catch (e) {
    return "Failed: " + String(e.shortMessage || e.message).slice(0, 400);
  }
}
let toolFork = null, toolCalls = 0;
// an address with the wrong number of digits is one the model made up or copied badly: say that, not "invalid"
const badAddr = a => { const h = String(a ?? "").replace(/^0x/i, ""); return /^[0-9a-fA-F]{40}$/.test(h) ? null : `"${a}" is not an address: it has ${h.length} characters after 0x and needs exactly 40 hex digits. Do not guess or retype addresses. Copy one from the library or from a contract's answer.`; };
async function runRead({ address, signature, args = [] }) {
  try {
    toolFork ??= await startFork(chainId);
    const to = getAddress(String(address).toLowerCase());
    if (((await toolFork.pub.getCode({ address: to })) ?? "0x") === "0x") return "There is no contract at this address on this network.";
    const it = item(signature, true);
    if (it.stateMutability !== "view" && it.stateMutability !== "pure") return `${it.name} is not a view function: read cannot call it.` + (SIM ? " Try it with the simulate tool." : "");
    const r = await toolFork.pub.readContract({ address: to, abi: [it], functionName: it.name, args: it.inputs.map((x, i) => cast(args[i], x.type)) });
    return JSON.stringify(r, (_, v) => (typeof v === "bigint" ? v.toString() : v)).slice(0, 3000);
  } catch (e) {
    return "Failed: " + String(e.shortMessage || e.message).slice(0, 400);
  }
}
async function ask(messages) {
  const t0 = Date.now();
  let thinking = "", usage = null;
  for (;;) {
    const res = await longFetch(m.url + "/chat/completions", {
      dispatcher: patient,
      method: "POST",
      headers: { "content-type": "application/json", ...(m.key ? { authorization: `Bearer ${m.key}` } : {}) },
      body: JSON.stringify({ model: m.model, messages, max_tokens: m.max_tokens ?? 16000, ...(TOOLS && toolCalls < 40 ? { tools: toolList } : {}) }),
    });
    if (!res.ok) throw new Error(`${m.url}: ${res.status} ${(await res.text()).slice(0, 300)}`);
    const d = await res.json();
    const msg = d.choices[0].message;
    thinking += msg.reasoning_content || "";
    usage = d.usage;
    if (!msg.tool_calls?.length) return { text: msg.content || "", thinking, usage, seconds: Math.round((Date.now() - t0) / 1000) };
    messages.push({ role: "assistant", content: msg.content || "", tool_calls: msg.tool_calls });
    for (const c of msg.tool_calls) {
      toolCalls++;
      let out;
      const key = c.function.name + c.function.arguments, times = (seen.get(key) ?? 0) + 1;
      seen.set(key, times);
      try {
        const a = JSON.parse(c.function.arguments), f = c.function.name;
        if (a.address !== undefined && badAddr(a.address)) out = badAddr(a.address);
        else if (times > 2) out = "You already made this exact call " + (times - 1) + " times and the answer does not change. Do something different, or write the app.";
        else if (f === "abi") out = await runAbi(a);
        else if (f === "simulate") out = await simulate((toolFork ??= await startFork(chainId)), a);
        else if (f === "lookup") out = lookup(a);
        else out = await runRead(a);
      } catch (e) { out = "Failed: bad arguments: " + e.message; }
      console.log(`    ${c.function.name} ${c.function.arguments.slice(0, 160)} -> ${out.slice(0, 120)}`);
      messages.push({ role: "tool", tool_call_id: c.id, content: out });
    }
  }
}
/** The longest fenced block in the reply. */
function code(text) {
  const blocks = [...text.matchAll(/```[a-zA-Z]*\n([\s\S]*?)```/g)].map(x => x[1]);
  return blocks.sort((a, b) => b.length - a.length)[0] ?? null;
}

const FILE = SE2 ? "app/page.tsx" : "src/App.tsx";
const FIX = Number(opt("fix", 4)), REPAIR = Number(opt("repair", 2)), SMOKE = TOOLS ? Number(opt("smoke", 2)) : 0;
const messages = [{ role: "system", content: system }, { role: "user", content: user }];
save("prompt.md", system + "\n\n---\n\n" + user);
const tries = [];
let fixes = 0, repairs = 0, smokes = 0, final = null, src = null;
for (let n = 1; ; n++) {
  const a = await ask(messages);
  messages.push({ role: "assistant", content: a.text });
  const got = code(a.text);
  const t = { n, seconds: a.seconds, usage: a.usage, thinking: a.thinking.length };
  tries.push(t);
  let next;
  if (!got) {
    t.kind = "no code";
    next = fixes++ < FIX ? `There is no code block in that. Answer with the whole ${FILE} in one \`\`\`tsx block.` : null;
  } else {
    src = got;
    save(`v${n}.tsx`, src);
    const b = build(src, work);
    if (!b.ok) {
      t.kind = b.stage;
      t.errors = b.errors;
      final = { build: b, steps: [], passed: 0, total: 0 };
      next = fixes++ < FIX ? `It does not ${b.stage}:\n\n${b.errors}\n\nAnswer with the whole corrected src/App.tsx in one \`\`\`tsx block.` : null;
    } else if (smokes < SMOKE && (t.problems = (await smoke(src, work, chainId)).problems).length) {
      // the general check: no task knowledge, only what the wallet saw go wrong
      smokes++;
      t.kind = "trial run: " + t.problems.length + " problems";
      next = `It builds. Opened in the wallet, this went wrong:\n\n${t.problems.map(p => "- " + p).join("\n")}\n\nUse the read tool to find out why, then answer with the whole corrected src/App.tsx in one \`\`\`tsx block.`;
    } else {
      const r = await grade(task, src, work);
      t.kind = "tried";
      t.result = r;
      final = r;
      if (r.passed === r.total) next = null;
      else {
        const bad = r.steps.filter(s => !s.ok).map(s => `- ${s.name}: ${s.why}`).join("\n");
        const errs = r.errors.length ? `\n\nErrors in the browser console:\n${r.errors.map(e => "- " + e).join("\n")}` : "";
        next = repairs++ < REPAIR ? `It builds. Tried in the wallet, this went wrong:\n\n${bad}${errs}\n\nAnswer with the whole corrected src/App.tsx in one \`\`\`tsx block.` : null;
      }
    }
  }
  console.log(`  try ${n} (${a.seconds}s): ${t.kind}${t.result ? " " + line(t.result) : ""}`);
  save("transcript.json", messages);
  save("result.json", { who, level, task, at: stamp, model: m.model, rounds: n, fixes, repairs, smokes, toolCalls, final, tries });
  if (!next) break;
  messages.push({ role: "user", content: next });
}
toolFork?.stop();
if (src) save("App.tsx", src);
console.log(`${who} · ${level} · ${task}: ${final ? line(final) : "no code"} after ${tries.length} tries`);
if (final) show(final);
process.exit(0);

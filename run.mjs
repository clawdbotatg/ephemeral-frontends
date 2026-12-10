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
import { describe, haveAbis, find } from "./abis/lookup.mjs";
import { Agent, fetch as longFetch } from "undici";
import { simulate, lookup, item, cast, useApp } from "./host/tools.mjs";
import { nameErrors } from "./abis/errors.mjs";

// A local model can read the prompt for many minutes before its first byte: no timeouts.
const patient = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

const args = process.argv.slice(2);
const task = args[0];
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : true;
};
if (!task || !["task.md", "ask.md"].some(f => fs.existsSync(path.join(ROOT, "tasks", task, f)))) {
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
  edits: () => "", // a fix may be a few search/replace blocks instead of the whole file again
  selftest: () => "", // the model uses its own built app (use_app) before it is graded
  ask: () => "", // the request is one line (tasks/<task>/ask.md): no parts listed, no test names. The model names its own
  split: () => "", // with tools: look things up first and write notes; then write the app in a fresh chat with only the notes
  skills: () => SKILLS.map(s => `# ethskills: ${s}\n\n` + fs.readFileSync(path.join(SKILLS_DIR, s, "SKILL.md"), "utf8").trim()).join("\n\n"),
};
if (withs.includes("skills") && !fs.existsSync(SKILLS_DIR)) throw new Error("no ethskills copy: npm run skills");
for (const w of withs) if (!context[w]) throw new Error(`--with ${w}: unknown (kit, facts, skills, tools, abis, sim, library, split, edits, selftest, ask)`);
const SIM = withs.includes("sim"), LIBRARY = withs.includes("library");
const SELF = withs.includes("selftest"); // the model uses its own built app in the test wallet before it is graded
let lastDist = null;
const TOOLS = withs.includes("tools") || withs.includes("abis") || SIM || LIBRARY;
const chainId = (await import(path.join(ROOT, "tasks", task, "check.mjs"))).chain;
const system = read(SE2 ? "CONTRACT-SE2.md" : "CONTRACT.md") + (TOOLS ? ("\n\n" + read("TOOLS.md") + (withs.includes("abis") ? "\n\nYou also have an `abi` tool: give it an address and it lists the contract's name and functions. Use it instead of guessing a function's name or its arguments. And a `find` tool: give it a contract's name (or part) and it lists the verified contracts on this network with that name, with addresses. An address you remember is often wrong in its last digits: when a read says there is no contract there, use `find`, do not guess again." : "") + (SIM ? "\n\n" + read("TOOLS-SIM.md") : "") + (LIBRARY ? "\n\n" + read("TOOLS-LIBRARY.md") : "")).replace("{chain}", { 1: "Ethereum mainnet", 8453: "Base" }[chainId]) : "");
const ASK = withs.includes("ask");
// --with ask: what a person would really say. Nobody lists the parts or the names; the model decides both.
const TASK = ASK
  ? read(`tasks/${task}/ask.md`).trim() + "\n\nThat is all the user said. Decide what the app must show and do for this to be useful: the balances and numbers that matter, every action the request implies (and its way back: if they can put in, they can take out), Max where it helps. No test names are given: give every number, input and button your own short `data-test` name (like `wallet-balance`, `amount`, `deposit`, `result`), and one element named `result` for the outcome or the error."
  : read(`tasks/${task}/task.md`);
const user = [...withs.map(w => context[w]()).filter(Boolean), "# The app to build\n\n" + TASK].join("\n\n---\n\n");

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
  const r = await grade(task, src, work, { types: opt("types") !== "0" });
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
const SIMULATE = { type: "function", function: { name: "simulate", description: "Send transactions from the test wallet on a copy of the chain, in order, and see whether each works and what tokens and ETH the wallet gained or lost. Nothing is kept. Use it to check every transaction your app will send.", parameters: { type: "object", properties: { calls: { type: "array", items: { type: "object", properties: { to: { type: "string" }, signature: { type: "string", description: "e.g. function deposit(uint256 assets, address receiver) returns (uint256). Leave out for a plain ETH transfer." }, args: { type: "array", items: { type: "string" } }, value: { type: "string", description: "ETH to send with the call, in wei" }, wait: { type: "string", description: "Seconds to move the clock forward after this call, e.g. \"65\" between an ENS commit and its register." } }, required: ["to"] } }, reads: { type: "array", description: "View calls to make after the transactions, before everything is undone: see a balance or a position as it is afterwards.", items: { type: "object", properties: { address: { type: "string" }, signature: { type: "string" }, args: { type: "array", items: { type: "string" } } }, required: ["address", "signature"] } }, give: { type: "object", description: "ERC-20 tokens the wallet should hold first: token address -> whole coins, e.g. {\"0xA0b8...\": \"1000\"}. The wallet always has 10 ETH.", additionalProperties: { type: "string" } } }, required: ["calls"] } } };
const LOOKUP = { type: "function", function: { name: "lookup", description: "Search the local library of checked notes on protocols and tokens: addresses, functions, units, traps. Give a few words, e.g. 'aave usdc supply' or 'ens register'.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } };
const ABIS = withs.includes("abis");
const FIND = { type: "function", function: { name: "find", description: "Find verified contracts on this network by name or part of a name (RocketDepositPool, \"rocket storage\"). Gives addresses. Use it when you know what a contract is called but not where it is, instead of writing an address from memory.", parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } } };
const USE = { type: "function", function: { name: "use_app", description: "Use your built app in the test wallet the way a person would: type into inputs, press buttons, and see what every named element shows after each step, and whether the wallet signed. A fresh wallet and a fresh copy of the chain each call. Example: {\"give\":{\"0xToken\":\"1000\"},\"steps\":[{\"type\":\"amount\",\"text\":\"100\"},{\"press\":\"deposit\"},{\"press\":\"max\"},{\"press\":\"withdraw\"}]}. One thing per step. A press already waits for the wallet and the chain.", parameters: { type: "object", properties: { give: { type: "object", description: "ERC-20 tokens the wallet should hold first: token address -> whole coins. The wallet always has 10 ETH.", additionalProperties: { type: "string" } }, steps: { type: "array", description: "Up to 12, in order. Names are your data-test names.", items: { type: "object", properties: { type: { type: "string", description: "data-test name of an input to type into" }, text: { type: "string", description: "what to type" }, press: { type: "string", description: "data-test name of a button to press" }, wait: { type: "string", description: "seconds to wait. Up to 120 is a real wait (a countdown in the app runs). More than 120 only moves the clock of the chain (interest grows)" }, cancel: { type: "boolean", description: "true: the user cancels in the wallet from now on. false: signs again" } } } } }, required: ["steps"] } } };
const toolList = [READ, ...(ABIS ? [ABI, FIND] : []), ...(SIM ? [SIMULATE] : []), ...(LIBRARY ? [LOOKUP] : [])];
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
let researching = false;
const lookedUp = new Set(); // library notes read while researching: the writer gets them whole, not the model's summary of them
let toolFork = null, toolCalls = 0, left = 0; // left: tool calls this round may still make
// an address with the wrong number of digits is one the model made up or copied badly: say that, not "invalid"
const badAddr = a => { const h = String(a ?? "").replace(/^0x/i, ""); return /^[0-9a-fA-F]{40}$/.test(h) ? null : `"${a}" is not an address: it has ${h.length} characters after 0x and needs exactly 40 hex digits. Do not guess or retype addresses. Copy one from the library or from a contract's answer.`; };
async function runRead({ address, signature, args = [] }) {
  try {
    toolFork ??= await startFork(chainId);
    const to = getAddress(String(address).toLowerCase());
    if (((await toolFork.pub.getCode({ address: to })) ?? "0x") === "0x") return "There is no contract at this address on this network.";
    const it = item(signature, true);
    if (it.stateMutability !== "view" && it.stateMutability !== "pure") return `${it.name} is not a view function: read cannot call it.` + (SIM ? " Try it with the simulate tool." : "");
    const r = await toolFork.pub.readContract({ address: to, abi: [it], functionName: it.name, args: it.inputs.map((x, i) => cast(args[i], x)) });
    return JSON.stringify(r, (_, v) => (typeof v === "bigint" ? v.toString() : v)).slice(0, 3000);
  } catch (e) {
    return "Failed: " + String(e.shortMessage || e.message).slice(0, 400);
  }
}
// --think N: most tokens the model may spend thinking before each reply (llama-server). Without it Qwen
// sometimes thinks for 14 minutes and then answers nothing.
const THINK = Number(opt("think", m.think ?? 0)) || 0;
async function ask(messages) {
  const t0 = Date.now();
  let thinking = "", usage = null, nudged = false, badCalls = 0;
  for (;;) {
    const res = await longFetch(m.url + "/chat/completions", {
      dispatcher: patient,
      method: "POST",
      headers: { "content-type": "application/json", ...(m.key ? { authorization: `Bearer ${m.key}` } : {}) },
      body: JSON.stringify({ model: m.model, messages, max_tokens: m.max_tokens ?? 16000, ...(THINK > 0 ? { thinking_budget_tokens: THINK } : {}), ...(TOOLS && left > 0 ? { tools: SELF && !researching && lastDist ? [...toolList, USE] : toolList } : {}) }),
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 300);
      // llama-server gives up on a tool call it cannot parse (a huge argument, cut off): tell the model, go on
      if (res.status === 500 && /parse tool call/i.test(body) && badCalls++ < 3) {
        console.log("    (a tool call that was not valid JSON)");
        // twice in one turn: it is stuck writing endless hex. Take the tools away so it writes what it has
        if (badCalls >= 2) left = 0;
        messages.push({ role: "user", content: badCalls >= 2 ? `That tool call was again not valid JSON. No more tool calls now: write the ${researching ? "notes" : "app"} with what you know.` : "Your last tool call was not valid JSON, most likely one argument was far too long. Do not pass long hex data (encoded calldata, init code): give `signature` and `args` and let the tool encode, or skip that check. Go on." });
        continue;
      }
      throw new Error(`${m.url}: ${res.status} ${body}`);
    }
    const d = await res.json();
    const msg = d.choices[0].message;
    thinking += msg.reasoning_content || "";
    usage = d.usage;
    // out of calls, a small model still writes one as text: say plainly that it is time to write
    if (!msg.tool_calls?.length && TOOLS && left <= 0 && (researching ? /<tool_call>/.test(msg.content || "") : !/```/.test(msg.content || "")) && !nudged) {
      nudged = true;
      messages.push({ role: "assistant", content: msg.content || "" }, { role: "user", content: researching ? "You have no tool calls left. Write the notes now." : `You have no tool calls left. Write the app now with what you know: the whole ${FILE} in one \`\`\`tsx block.` });
      continue;
    }
    if (!msg.tool_calls?.length) return { text: msg.content || "", thinking, usage, seconds: Math.round((Date.now() - t0) / 1000) };
    messages.push({ role: "assistant", content: msg.content || "", tool_calls: msg.tool_calls });
    for (const c of msg.tool_calls) {
      toolCalls++;
      left--;
      let out;
      const key = c.function.name + c.function.arguments, times = (seen.get(key) ?? 0) + 1;
      seen.set(key, times);
      try {
        const a = JSON.parse(c.function.arguments), f = c.function.name;
        if (a.address !== undefined && !/^wallet$/i.test(a.address) && badAddr(a.address)) out = badAddr(a.address);
        else if (times > 2) out = "You already made this exact call " + (times - 1) + " times and the answer does not change. Do something different, or write the app.";
        else if (f === "abi") out = await runAbi(a);
        else if (f === "use_app") out = await useApp(lastDist, chainId, a);
        else if (f === "find") out = await find(chainId, a.name, (toolFork ??= await startFork(chainId)).pub);
        else if (f === "simulate") out = await simulate((toolFork ??= await startFork(chainId)), a);
        else if (f === "lookup") { out = lookup(a); if (researching && !/^(Nothing matches|The library is empty)/.test(out)) lookedUp.add(out); }
        else out = await runRead(a);
      } catch (e) {
        out = "Failed: bad arguments: " + e.message;
        // arguments that are not JSON (cut off, or endless digits) must not stay in the chat:
        // llama-server refuses every later request that carries them
        try { JSON.parse(c.function.arguments); } catch { out = "Failed: the arguments were not valid JSON (too long, or cut off). Amounts are short whole numbers in a string, like \"1000000000000000000\" for 1 ETH."; c.function.arguments = "{}"; }
      }
      console.log(`    ${c.function.name} ${c.function.arguments.slice(0, 160)} -> ${out.slice(0, 120)}`);
      out = nameErrors(out); // "custom error 0x47bc4b2c" → "error NotEnoughAvailableUserBalance"
      if (left === 5) out += `\n\n(5 tool calls left. Then write the ${researching ? "notes" : "app"}.)`;
      if (left <= 0) out += `\n\n(That was your last tool call. Now write the ${researching ? "notes" : "app"}.)`;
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
// --with edits: a 16 KB file takes Qwen two minutes to write out again. A fix is usually three lines.
const EDITS = withs.includes("edits");
const EDIT_RE = /<<<<<<< SEARCH\n([\s\S]*?)\n?=======\n([\s\S]*?)\n?>>>>>>> REPLACE/g;
// → { src } with every block applied, or { miss } naming the first block whose SEARCH text is not in the file
function applyEdits(text, file) {
  const blocks = [...text.matchAll(EDIT_RE)];
  if (!blocks.length) return null;
  let out = file;
  for (const [, find, put] of blocks) {
    if (find && out.split(find).length === 2) { out = out.replace(find, () => put); continue; }
    // the same lines but for spaces at the line ends or the indent
    const loose = s => s.split("\n").map(l => l.trim()).join("\n");
    const lines = out.split("\n"), want = loose(find).split("\n");
    const at = lines.findIndex((_, i) => want.every((w, j) => (lines[i + j] ?? "\0").trim() === w));
    if (!find.trim() || at < 0) return { miss: find.slice(0, 300) };
    lines.splice(at, want.length, put);
    out = lines.join("\n");
  }
  return { src: out };
}
const HOW = EDITS
  ? `Answer with only the lines that change, as one or more blocks like this (SEARCH is copied exactly from the file, a few lines, enough to be found once):\n\n<<<<<<< SEARCH\nold lines\n=======\nnew lines\n>>>>>>> REPLACE\n\nOr, for a big change, the whole ${FILE} in one \`\`\`tsx block.`
  : `Answer with the whole corrected ${FILE} in one \`\`\`tsx block.`;
// the names the task asks for: "- `amount`: ..." or "- `a`, `b`: as usual"
const NAMES = ASK ? [] : [...new Set(read(`tasks/${task}/task.md`).split("Test names:")[1]?.split("\n").filter(l => l.startsWith("- ")).flatMap(l => [...l.split(":")[0].matchAll(/`([a-z0-9-]+)`/g)].map(x => x[1])) ?? [])];
let names = 0;
const CALLS = Number(opt("calls", 30)), LOOK = opt("look", "1") !== "0";
// --types N: after N rounds of type errors, build without the type check. A type error such as "string is not
// assignable to Kind" does not stop the app working, and each round costs minutes.
const TYPES = Number(opt("types", 99));
let typeFails = 0;
const FIX = Number(opt("fix", 4)), REPAIR = Number(opt("repair", 2)), SMOKE = TOOLS ? Number(opt("smoke", 2)) : 0;
const SPLIT = withs.includes("split") && TOOLS;
let notes = "";
if (SPLIT) {
  // piece 1: find things out, write them down. Piece 2 starts clean: it never sees the tool chatter
  researching = true;
  left = CALLS;
  const ask1 = [
    { role: "system", content: system + "\n\n## This step: research only\n\nDo NOT write the app in this step. Use your tools to find out everything the app needs, then answer with notes for the person who will write it (they have no tools and see only your notes). Notes, under 600 words:\n- every contract address the app uses, with what it is\n- every function the app reads or sends, as a full Solidity signature, with units and decimals of each value\n- each user action as an ordered list of calls (the ones you saw work in simulate)\n- traps you found\nWrite only what you checked with a tool or read in the library. Copy addresses exactly." },
    { role: "user", content: "# The app to build\n\n" + TASK },
  ];
  const a = await ask(ask1);
  notes = a.text.trim();
  researching = false;
  save("notes.md", notes);
  save("research.json", ask1);
  console.log(`  research (${a.seconds}s, ${toolCalls} tool calls): ${notes.length} characters of notes`);
}
const library = lookedUp.size ? "\n\n---\n\n# From the library (checked; where your notes and this differ, this is right)\n\n" + [...lookedUp].join("\n\n---\n\n").slice(0, 16000) : "";
const messages = [{ role: "system", content: system }, { role: "user", content: user + library + (notes ? "\n\n---\n\n# Notes from the research step (checked on chain)\n\n" + notes + "\n\nWrite the app from these notes. You do not need tools before your first answer." : "") }];
save("prompt.md", system + "\n\n---\n\n" + user);
const tries = [];
let selfs = 0, fixes = 0, repairs = 0, smokes = 0, looks = 0, looking = false, sm = null, final = null, src = null;
for (let n = 1; ; n++) {
  left = TOOLS ? (n === 1 ? (SPLIT ? 0 : CALLS) : Math.min(10, CALLS)) : 0; // a full budget to look around, a small one to fix
  const a = await ask(messages);
  messages.push({ role: "assistant", content: a.text });
  let got = null, miss = null;
  const ed = EDITS && src ? applyEdits(a.text, src) : null;
  // keep the whole file as it now stands in the chat, so the next edit is made against the right text
  if (ed?.src) { got = ed.src; messages[messages.length - 1].content = "```tsx\n" + got + "\n```"; console.log(`    (${[...a.text.matchAll(EDIT_RE)].length} edits)`); }
  else if (ed?.miss) miss = ed.miss;
  else got = code(a.text);
  // asked to look at its own page, it may say all is right: go on to the test with the file it has
  const saidOk = !got && looking && src && /^\s*OK\b/i.test(a.text);
  if (saidOk) got = src;
  const wasLook = looking;
  looking = false;
  const t = { n, seconds: a.seconds, usage: a.usage, thinking: a.thinking.length };
  tries.push(t);
  let next;
  if (!got) {
    t.kind = miss ? "edit not found" : "no code";
    next = miss ? (fixes++ < FIX + 2 ? `This SEARCH text is not in the file, so nothing was changed:\n\n${miss}\n\nCopy the lines exactly as they are in your last full file. Or answer with the whole ${FILE} in one \`\`\`tsx block.` : null) : fixes++ < FIX ? `There is no code block in that. Answer with the whole ${FILE} in one \`\`\`tsx block.` : null;
  } else {
    src = got;
    save(`v${n}.tsx`, src);
    const b = build(src, work, { types: typeFails < TYPES });
    if (!b.ok && b.stage === "typecheck") typeFails++;
    else if (typeFails >= TYPES) console.log("    (built without the type check)");
    const missing = NAMES.filter(x => !src.includes(`data-test="${x}"`) && !new RegExp(`pill="${x}"`, "i").test(src) && !src.includes(`"${x}"`));
    if (b.ok && missing.length && names++ < 2) {
      t.kind = "names missing: " + missing.join(", ");
      next = `It builds, but these test names from the task are on no element: ${missing.map(x => "`" + x + "`").join(", ")}. Put each on its element as data-test="name" (the button itself, the input itself). ${HOW}`;
    } else if (!b.ok) {
      t.kind = b.stage;
      t.errors = b.errors;
      final = { build: b, steps: [], passed: 0, total: 0 };
      next = fixes++ < FIX ? `It does not ${b.stage}:\n\n${b.errors}\n\n${HOW}` : null;
    } else if (!wasLook && smokes < SMOKE && (sm = await smoke(src, work, chainId, { types: typeFails < TYPES })) && (t.problems = sm.problems).length) {
      // the general check: no task knowledge, only what the wallet saw go wrong
      smokes++;
      t.problems = t.problems.map(nameErrors);
      t.kind = "trial run: " + t.problems.length + " problems";
      next = `It builds. Opened in the wallet, this went wrong:\n\n${t.problems.map(p => "- " + p).join("\n")}\n\nUse the read tool to find out why. ${HOW}`;
    } else if (!wasLook && TOOLS && LOOK && looks++ < 1 && sm?.page) {
      // no failed reads: show it the page. Wrong decimals and empty numbers show up here and nowhere else
      looking = true;
      t.kind = "look";
      next = `It builds and opens. The test wallet has exactly 1 ETH and no tokens. This is the text on the page:\n\n${sm.page}\n\nCheck every number against that (1 ETH must read as 1, not 1000000000000000000 or 0.000000000000000001). If something is wrong or missing, fix it. ${HOW} If it is all right, answer with only: OK`;
    } else if (SELF && TOOLS && !(saidOk && selfs > 0) && selfs++ < 3) {
      // it has never pressed its own buttons. A button that stays off, a call that reverts, a number that does not
      // update: it finds these itself, with no test written by anyone
      looking = true;
      lastDist = b.dist;
      t.kind = "self-test";
      next = selfs === 1
        ? `It builds and opens. Now use it yourself with the \`use_app\` tool, as the user would, before anyone else does. Give the wallet the tokens it needs. Do what the app is for, start to finish: type a normal amount and press each button in a sensible order (put in, then take some out, then Max and take the rest). If the result only says that something failed and not why, first make it show the real error message, then try again. After each step read what the page shows: did the wallet sign, did the numbers change the right way, does the result say so. A button that is OFF when it should be on is a bug in your app. Two or three calls are enough. Then fix what is wrong. ${HOW} If everything worked, answer with only: OK`
        : `That is built. Use it once more with \`use_app\` to see that your fix works and nothing else broke. Then fix what is still wrong. ${HOW} If everything works, answer with only: OK`;
    } else {
      // --with ask: the check looks for its own names. Ask the model which of its elements is which, rename, grade that.
      let graded = src;
      if (ASK && fs.existsSync(path.join(ROOT, "tasks", task, "task.md"))) {
        const mine = [...new Set([...src.matchAll(/data-test=\{?["'`]([a-z0-9-]+)["'`]/gi)].map(x => x[1]))];
        const want = read(`tasks/${task}/task.md`).split("Test names:")[1] ?? "";
        const q = await longFetch(m.url + "/chat/completions", { dispatcher: patient, method: "POST", headers: { "content-type": "application/json", ...(m.key ? { authorization: "Bearer " + m.key } : {}) },
          body: JSON.stringify({ model: m.model, max_tokens: 2000, ...(THINK > 0 ? { thinking_budget_tokens: 1000 } : {}), messages: [{ role: "user", content: "A test looks for these elements in an app, by these names:\n" + want + "\n\nThe app's file is below. Its own data-test names: " + mine.join(", ") + ".\n\nFor each of the test's names, which of the app's names is that element? Answer with only JSON: {\"test name\": \"app name or null\"}.\n\n```tsx\n" + src + "\n```" }] }) }).then(r => r.json()).catch(() => null);
        let map = {};
        try { map = JSON.parse((q?.choices?.[0]?.message?.content ?? "").match(/\{[\s\S]*\}/)[0]); } catch {}
        // two passes so a swap (a -> b, b -> a) cannot collide
        const pairs = Object.entries(map).filter(([theirs, ours]) => ours && theirs !== ours && mine.includes(ours));
        // only where it is a data-test: "deposit" is also a function name
        pairs.forEach(([, ours], i) => (graded = graded.replace(new RegExp(`(data-test=\\{?["'\`])${ours}(["'\`])`, "g"), `$1\u0000${i}$2`)));
        pairs.forEach(([theirs], i) => (graded = graded.split(`\u0000${i}`).join(theirs)));
        save("names.json", { mine, map });
        console.log(`    (names: ${Object.entries(map).map(([a, b]) => `${a}=${b}`).join(", ").slice(0, 300)})`);
      }
      const r = await grade(task, graded, work, { types: typeFails < TYPES });
      t.kind = "tried";
      t.result = r;
      final = r;
      if (r.passed === r.total) next = null;
      else {
        const bad = r.steps.filter(s => !s.ok).map(s => `- ${s.name}: ${nameErrors(s.why)}`).join("\n");
        const errs = r.errors.length ? `\n\nErrors in the browser console:\n${r.errors.map(e => "- " + e).join("\n")}` : "";
        next = repairs++ < REPAIR ? `It builds. Tried in the wallet, this went wrong:\n\n${bad}${errs}\n\n${HOW}` : null;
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

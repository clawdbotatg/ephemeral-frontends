#!/usr/bin/env node
// One task, one model: ask for App.tsx, fix it until it type-checks, try it in the test wallet, tell the model what
// went wrong, try again. Everything is kept in runs/.
//   node run.mjs <task> --model qwen4 [--with kit,facts,skills] [--fix 4] [--repair 2]
//   node run.mjs <task> --app file.tsx --as fable [--with kit]     grade a file someone else wrote
//   node run.mjs <task> --prompt [--with kit]                       print what the model is told
import fs from "node:fs";
import path from "node:path";
import { ROOT, grade, build } from "./host/lib.mjs";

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
const level = withs.join("+") || "bare";
const read = f => fs.readFileSync(path.join(ROOT, f), "utf8").trim();

// What each --with adds to the prompt.
// ethskills: our own fresh copy of the repo behind ethskills.com (npm run skills updates it)
const SKILLS_DIR = process.env.ETHSKILLS || path.join(ROOT, ".ethskills");
const SKILLS = ["frontend-ux", "frontend-playbook", "building-blocks", "addresses", "wallets"];
const context = {
  kit: () => read("KIT.md"),
  facts: () => (fs.existsSync(path.join(ROOT, "tasks", task, "facts.md")) ? "# Facts for this app (checked on chain)\n\n" + read(`tasks/${task}/facts.md`) : ""),
  skills: () => SKILLS.map(s => `# ethskills: ${s}\n\n` + fs.readFileSync(path.join(SKILLS_DIR, s, "SKILL.md"), "utf8").trim()).join("\n\n"),
};
if (withs.includes("skills") && !fs.existsSync(SKILLS_DIR)) throw new Error("no ethskills copy: npm run skills");
for (const w of withs) if (!context[w]) throw new Error(`--with ${w}: unknown (kit, facts, skills)`);
const system = read("CONTRACT.md");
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
async function ask(messages) {
  const t0 = Date.now();
  const res = await fetch(m.url + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", ...(m.key ? { authorization: `Bearer ${m.key}` } : {}) },
    body: JSON.stringify({ model: m.model, messages, max_tokens: m.max_tokens ?? 16000, stream: true, stream_options: { include_usage: true } }),
  });
  if (!res.ok) throw new Error(`${m.url}: ${res.status} ${(await res.text()).slice(0, 300)}`);
  let text = "", thinking = "", usage = null, buf = "";
  const dec = new TextDecoder();
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const l = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!l.startsWith("data:") || l === "data: [DONE]") continue;
      const d = JSON.parse(l.slice(5));
      const delta = d.choices?.[0]?.delta;
      if (delta?.content) text += delta.content;
      if (delta?.reasoning_content) thinking += delta.reasoning_content;
      if (d.usage) usage = d.usage;
    }
  }
  return { text, thinking, usage, seconds: Math.round((Date.now() - t0) / 1000) };
}
/** The longest fenced block in the reply. */
function code(text) {
  const blocks = [...text.matchAll(/```[a-zA-Z]*\n([\s\S]*?)```/g)].map(x => x[1]);
  return blocks.sort((a, b) => b.length - a.length)[0] ?? null;
}

const FIX = Number(opt("fix", 4)), REPAIR = Number(opt("repair", 2));
const messages = [{ role: "system", content: system }, { role: "user", content: user }];
save("prompt.md", system + "\n\n---\n\n" + user);
const tries = [];
let fixes = 0, repairs = 0, final = null, src = null;
for (let n = 1; ; n++) {
  const a = await ask(messages);
  messages.push({ role: "assistant", content: a.text });
  const got = code(a.text);
  const t = { n, seconds: a.seconds, usage: a.usage, thinking: a.thinking.length };
  tries.push(t);
  let next;
  if (!got) {
    t.kind = "no code";
    next = fixes++ < FIX ? "There is no code block in that. Answer with the whole src/App.tsx in one ```tsx block." : null;
  } else {
    src = got;
    save(`v${n}.tsx`, src);
    const b = build(src, work);
    if (!b.ok) {
      t.kind = b.stage;
      t.errors = b.errors;
      final = { build: b, steps: [], passed: 0, total: 0 };
      next = fixes++ < FIX ? `It does not ${b.stage}:\n\n${b.errors}\n\nAnswer with the whole corrected src/App.tsx in one \`\`\`tsx block.` : null;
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
  save("result.json", { who, level, task, at: stamp, model: m.model, rounds: n, fixes, repairs, final, tries });
  if (!next) break;
  messages.push({ role: "user", content: next });
}
if (src) save("App.tsx", src);
console.log(`${who} · ${level} · ${task}: ${final ? line(final) : "no code"} after ${tries.length} tries`);
if (final) show(final);
process.exit(0);

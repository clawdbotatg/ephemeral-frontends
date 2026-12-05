#!/usr/bin/env node
// The newest run of every (who, level, task) as one table.   node report.mjs
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./host/lib.mjs";

const runs = path.join(ROOT, "runs");
const rows = {}; // "who · level" → task → cell
const tasks = fs.readdirSync(path.join(ROOT, "tasks")).sort();
const dirs = d => (fs.existsSync(d) ? fs.readdirSync(d).filter(x => fs.statSync(path.join(d, x)).isDirectory()).sort() : []);
for (const who of dirs(runs))
  for (const level of dirs(path.join(runs, who)))
    for (const task of dirs(path.join(runs, who, level))) {
      const last = dirs(path.join(runs, who, level, task)).pop();
      const f = path.join(runs, who, level, task, last ?? "", "result.json");
      if (!last || !fs.existsSync(f)) continue;
      const r = JSON.parse(fs.readFileSync(f, "utf8"));
      const first = r.tries.find(t => t.result)?.result;
      const fin = r.final;
      const cell = !fin ? "no code" : !fin.build.ok ? `no ${fin.build.stage}` : `${fin.passed}/${fin.total}` + (r.rounds > 1 ? ` (first ${first ? first.passed + "/" + first.total : "broke"}, ${r.rounds} tries)` : "");
      (rows[`${who} · ${level}`] ??= {})[task] = cell;
    }
console.log(`| | ${tasks.join(" | ")} |\n|---|${tasks.map(() => "---").join("|")}|`);
for (const [k, v] of Object.entries(rows)) console.log(`| ${k} | ${tasks.map(t => v[t] ?? "").join(" | ")} |`);

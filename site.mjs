#!/usr/bin/env node
// Every app that passed, built into site/ so a person can open it in Instant Wallet (Apps → paste the link).
//   node site.mjs            build site/
//   then: cd site && vercel deploy --prod --yes
import fs from "node:fs";
import path from "node:path";
import { ROOT, build } from "./host/lib.mjs";

const SITE = path.join(ROOT, "site");
fs.rmSync(SITE, { recursive: true, force: true });
fs.mkdirSync(SITE, { recursive: true });
const picks = []; // { who, level, task, src, note }
for (const f of fs.readdirSync(path.join(ROOT, "gold")).filter(f => f.endsWith(".tsx")))
  picks.push({ who: "by-hand", level: "reference", task: f.replace(".tsx", ""), src: path.join(ROOT, "gold", f), note: "written by Fable, the reference" });
const runs = path.join(ROOT, "runs");
for (const who of fs.readdirSync(runs).filter(d => d !== "gold" && fs.statSync(path.join(runs, d)).isDirectory()))
  for (const level of fs.readdirSync(path.join(runs, who)))
    for (const task of fs.readdirSync(path.join(runs, who, level))) {
      const stamps = fs.readdirSync(path.join(runs, who, level, task)).sort().reverse();
      for (const s of stamps) {
        const dir = path.join(runs, who, level, task, s);
        if (!fs.existsSync(path.join(dir, "result.json")) || !fs.existsSync(path.join(dir, "App.tsx"))) continue;
        const r = JSON.parse(fs.readFileSync(path.join(dir, "result.json"), "utf8"));
        const f = r.final;
        if (!f?.build?.ok || !f.total) break;
        picks.push({ who, level, task, src: path.join(dir, "App.tsx"), note: `${f.passed}/${f.total} checks, ${r.rounds} ${r.rounds === 1 ? "try" : "tries"}` });
        break;
      }
    }
const rows = [];
for (const p of picks) {
  const b = build(fs.readFileSync(p.src, "utf8"), path.join(ROOT, ".work", "site"));
  if (!b.ok) { console.log("skip (does not build):", p.src); continue; }
  const rel = [p.who, p.level.replace(/\+/g, "-"), p.task].join("/");
  const to = path.join(SITE, rel);
  fs.cpSync(b.dist, to, { recursive: true });
  // the app sits in a folder, not at the top: its own files by relative path (shared icons stay at /nets)
  const html = path.join(to, "index.html");
  fs.writeFileSync(html, fs.readFileSync(html, "utf8").replace(/(src|href)="\/assets\//g, '$1="./assets/'));
  if (!fs.existsSync(path.join(SITE, "nets")) && fs.existsSync(path.join(b.dist, "nets"))) fs.cpSync(path.join(b.dist, "nets"), path.join(SITE, "nets"), { recursive: true });
  fs.rmSync(path.join(to, "nets"), { recursive: true, force: true });
  rows.push({ ...p, rel });
  console.log("built", rel, "·", p.note);
}
const esc = s => s.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const groups = [...new Set(rows.map(r => r.who + " · " + r.level))];
fs.writeFileSync(path.join(SITE, "index.html"), `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Ephemeral frontends</title>
<style>body{font:15px/1.5 system-ui;max-width:720px;margin:24px auto;padding:0 16px;color:#111}h2{font-size:16px;margin:28px 0 6px}li{margin:6px 0}code{background:#f2f2f2;padding:2px 6px;border-radius:6px;font-size:12px;word-break:break-all}small{color:#666}button{font:inherit;font-size:12px;margin-left:6px}</style>
<h1>Ephemeral frontends</h1>
<p>Wallet apps written by a model. To try one: Instant Wallet → Apps → "Any other Safe App: paste its link". They do nothing in a normal tab. A model wrote these: read what the wallet shows before you sign.</p>
${groups.map(g => `<h2>${esc(g)}</h2><ul>${rows.filter(r => r.who + " · " + r.level === g).map(r => `<li><b>${esc(r.task)}</b> <small>${esc(r.note)}</small><br><code class="u" data-rel="${r.rel}/"></code><button onclick="navigator.clipboard.writeText(this.previousElementSibling.textContent);this.textContent='Copied'">Copy</button></li>`).join("")}</ul>`).join("")}
<script>for (const c of document.querySelectorAll(".u")) c.textContent = location.origin + "/" + c.dataset.rel;</script>`);
fs.writeFileSync(path.join(SITE, "vercel.json"), JSON.stringify({ cleanUrls: false, trailingSlash: true }, null, 2));
console.log(rows.length + " apps → site/");

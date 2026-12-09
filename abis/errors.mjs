// Names for custom errors. A revert comes back as a bare selector ("custom error 0x47bc4b2c"); the local ABI copy
// knows what most of them are called.   node abis/errors.mjs   builds ~/.iw-abis/errors.json once (about 20 s).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { decodeAbiParameters, toFunctionSelector } from "viem";

const DIR = process.env.IW_ABIS || path.join(process.env.HOME, ".iw-abis");
const FILE = path.join(DIR, "errors.json");
let table = null;

const sigType = p => (p.type.startsWith("tuple") ? `(${(p.components ?? []).map(sigType).join(",")})${p.type.slice(5)}` : p.type);

export function buildErrors() {
  const tmp = path.join(DIR, "errors.jsonl");
  const sql = `copy (select distinct e->>'name' as name, cast(e->'inputs' as varchar) as inputs from (select unnest(from_json(abi,'["json"]')) as e from abi where abi like '%"type":"error"%') where e->>'type'='error') to '${tmp}' (format json);`;
  const r = spawnSync("duckdb", ["-readonly", path.join(DIR, "abis.duckdb"), "-c", sql], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  const out = {};
  for (const line of fs.readFileSync(tmp, "utf8").split("\n")) {
    if (!line) continue;
    try {
      const { name, inputs } = JSON.parse(line);
      const ins = JSON.parse(inputs || "[]");
      const sel = toFunctionSelector(`${name}(${ins.map(sigType).join(",")})`);
      out[sel] ??= { name, inputs: ins.map(p => ({ name: p.name, type: p.type, ...(p.components ? { components: p.components } : {}) })) };
    } catch {}
  }
  fs.writeFileSync(FILE, JSON.stringify(out));
  fs.rmSync(tmp);
  return Object.keys(out).length;
}

/** "…custom error 0x47bc4b2c…" → the same text with the error's name (and values, when the data is there). */
export function nameErrors(text) {
  if (table === null) table = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, "utf8")) : {};
  return String(text).replace(/custom error (0x[0-9a-fA-F]{8})(?::\s*([0-9a-fA-F]+))?/g, (all, sel, data) => {
    const e = table[sel.toLowerCase()];
    if (!e) return all;
    let vals = "";
    if (data && e.inputs.length) {
      try {
        const v = decodeAbiParameters(e.inputs, "0x" + data);
        vals = "(" + e.inputs.map((p, i) => `${p.name || p.type}: ${typeof v[i] === "object" ? JSON.stringify(v[i], (_, x) => (typeof x === "bigint" ? x.toString() : x)) : v[i]}`).join(", ") + ")";
      } catch {}
    }
    return `error ${e.name}${vals}`;
  });
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(buildErrors() + " error names → " + FILE);

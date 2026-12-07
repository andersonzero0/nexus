import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Compares baseline reports: one table per model, one row per task, one column per variant.
 *
 *   node tests/baseline-gui/compare.ts [--model <name>] [--variants base,ui] [--since 2026-12-07] [report.json ...]
 *
 * Without files it reads every `reports/*.json` that has a `variant` field (written by `run.ts`; older reports do not).
 * A cell is `passes/runs`, the median seconds of the passing runs, and the 95 % Wilson interval of the pass rate, so a
 * difference smaller than the interval is not a result.
 */
const HERE = dirname(fileURLToPath(import.meta.url));

interface Row { readonly model?: string; readonly variant?: string; readonly task: string; readonly ok: boolean; readonly seconds: number; readonly steps: number }

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

/** 95 % Wilson score interval for k successes in n runs. */
export function wilson(k: number, n: number): [number, number] {
  if (n === 0) return [0, 1];
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}
const median = (xs: number[]): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
};
const pct = (x: number): string => `${String(Math.round(x * 100))}`;
function cell(rows: readonly Row[]): string {
  if (rows.length === 0) return "–";
  const k = rows.filter((r) => r.ok).length;
  const [lo, hi] = wilson(k, rows.length);
  const t = median(rows.filter((r) => r.ok).map((r) => r.seconds));
  return `${String(k)}/${String(rows.length)} (${pct(lo)}–${pct(hi)} %)${k > 0 ? ` ${String(t)} s` : ""}`;
}

const dir = join(HERE, "reports");
const since = arg("since");
const files = process.argv.slice(2).filter((a, i, all) => a.endsWith(".json") && !all[i - 1]?.startsWith("--")).map((f) => (f.includes("/") ? f : join(dir, f)));
const all = (files.length > 0 ? files : readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => join(dir, f))).filter((f) => !since || basename(f).slice(-100).match(/\d{4}-\d{2}-\d{2}/)?.[0]! >= since);

const rows: Row[] = [];
for (const f of all) {
  const data = JSON.parse(readFileSync(f, "utf8")) as Row[];
  for (const r of data) if (r.variant && r.model) rows.push(r);
}
const onlyModel = arg("model");
const models = [...new Set(rows.map((r) => r.model!))].filter((m) => !onlyModel || m === onlyModel).sort();
if (models.length === 0) { console.log("no report with model/variant fields (run.ts writes them)"); process.exit(0); }
const wanted = arg("variants")?.split(",");
for (const model of models) {
  const mine = rows.filter((r) => r.model === model);
  const variants = (wanted ?? [...new Set(mine.map((r) => r.variant!))]).sort();
  const tasks = [...new Set(mine.map((r) => r.task))].sort();
  console.log(`\n### ${model}\n\n| task | ${variants.join(" | ")} |\n|---|${variants.map(() => "---").join("|")}|`);
  for (const t of tasks) console.log(`| ${t} | ${variants.map((v) => cell(mine.filter((r) => r.task === t && r.variant === v))).join(" | ")} |`);
  console.log(`| **all** | ${variants.map((v) => cell(mine.filter((r) => r.variant === v))).join(" | ")} |`);
}

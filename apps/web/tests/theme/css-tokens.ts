import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Minimal token resolver for `tokens.css`: top-level rules only, `var()` chains, `oklch()` values (no browser needed). */
const CSS = readFileSync(resolve(import.meta.dirname, "../../src/shared/theme/tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

interface Rule {
  readonly selectors: readonly string[];
  readonly decls: ReadonlyMap<string, string>;
}

function parseRules(css: string): Rule[] {
  const rules: Rule[] = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open < 0) break;
    const head = css.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < css.length && depth > 0) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}") depth--;
      j++;
    }
    const body = css.slice(open + 1, j - 1);
    i = j;
    if (head.startsWith("@")) continue; // @media / @font-face: not part of the base token tables
    const decls = new Map<string, string>();
    for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) decls.set(m[1] ?? "", (m[2] ?? "").trim());
    rules.push({ selectors: head.split(",").map((s) => s.trim()), decls });
  }
  return rules;
}

const RULES = parseRules(CSS);
export type Theme = "light" | "dark";

function table(theme: Theme): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of RULES) {
    const light = r.selectors.includes(":root");
    const dark = r.selectors.some((s) => s === ":root.dark" || s === ':root[data-theme="dark"]');
    if (light || (theme === "dark" && dark)) for (const [k, v] of r.decls) out.set(k, v);
  }
  return out;
}
const TABLES: Record<Theme, Map<string, string>> = { light: table("light"), dark: table("dark") };

export function rawValue(theme: Theme, name: string): string {
  const v = TABLES[theme].get(name);
  if (v === undefined) throw new Error(`token ${name} is not defined for ${theme}`);
  return v;
}

export type RGB = readonly [number, number, number];

function oklchToSrgb(l: number, c: number, hDeg: number): RGB {
  const h = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin: RGB = [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
  return lin; // linear sRGB, clamped when used
}

export function resolveColor(theme: Theme, name: string, depth = 0): RGB {
  if (depth > 12) throw new Error(`token cycle at ${name}`);
  const raw = rawValue(theme, name);
  const ref = /^var\((--[\w-]+)\)$/.exec(raw);
  if (ref) return resolveColor(theme, ref[1] ?? "", depth + 1);
  const ok = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*[\d.]+)?\)$/.exec(raw);
  if (!ok) throw new Error(`token ${name} (${raw}) is not an oklch() value or a var() reference`);
  return oklchToSrgb(Number(ok[1]), Number(ok[2]), Number(ok[3]));
}

const clamp = (n: number): number => Math.min(1, Math.max(0, n));
/** WCAG relative luminance from linear sRGB. */
const luminance = ([r, g, b]: RGB): number => 0.2126 * clamp(r) + 0.7152 * clamp(g) + 0.0722 * clamp(b);

export function contrast(fg: RGB, bg: RGB): number {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

export const ratio = (theme: Theme, fg: string, bg: string): number => contrast(resolveColor(theme, fg), resolveColor(theme, bg));

#!/usr/bin/env node
// Budget and allowlist check for the personality layer (spec 002, FR-030/FR-033, contracts/personality.md).
// Fails when: the personality chunks (piixpal + stickers) exceed 150 KB gzip, a sticker component outside the allowlist in
// `src/shared/personality/catalog.ts` is in the build, or fonts exceed 250 KB woff2 (latin) in total.
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const assets = join(root, "dist", "assets");
const BUDGET_PERSONALITY_GZ = 150 * 1024;
const BUDGET_FONTS = 250 * 1024;

const catalog = readFileSync(join(root, "src/shared/personality/catalog.ts"), "utf8");
const allowed = new Set([...catalog.matchAll(/"([A-Z][A-Za-z]+Sticker)"/g)].map((m) => m[1]));
if (allowed.size === 0) fail("could not read the sticker allowlist from catalog.ts");

const files = readdirSync(assets);
let personalityGz = 0;
const problems = [];
for (const f of files.filter((n) => n.endsWith(".js"))) {
  const code = readFileSync(join(assets, f), "utf8");
  const isPersonality = /^(piixpal|stickers)/.test(f);
  if (isPersonality) personalityGz += gzipSync(code).length;
  // every sticker component present in ANY chunk must be allowlisted (a leak of the whole library would list hundreds)
  const present = new Set([...code.matchAll(/\b([A-Z][a-z]+[A-Za-z]*Sticker)\b/g)].map((m) => m[1]));
  for (const name of present) if (name !== "Sticker" && !allowed.has(name)) problems.push(`${f}: sticker "${name}" is not in the allowlist`);
}
if (personalityGz > BUDGET_PERSONALITY_GZ) problems.push(`personality chunks are ${kb(personalityGz)} gzip, over the ${kb(BUDGET_PERSONALITY_GZ)} budget`);
const fonts = files.filter((n) => n.endsWith(".woff2")).reduce((sum, n) => sum + readFileSync(join(assets, n)).length, 0);
if (fonts > BUDGET_FONTS) problems.push(`fonts are ${kb(fonts)}, over the ${kb(BUDGET_FONTS)} budget`);

console.log(`personality chunks: ${kb(personalityGz)} gzip (budget ${kb(BUDGET_PERSONALITY_GZ)}); fonts: ${kb(fonts)} woff2 (budget ${kb(BUDGET_FONTS)}); allowlisted stickers: ${String(allowed.size)}`);
if (problems.length > 0) fail(problems.join("\n"));

function kb(n) { return `${(n / 1024).toFixed(1)} KB`; }
function fail(msg) { console.error(`personality bundle check FAILED:\n${msg}`); process.exit(1); }

// Bundles the agent and its two dependencies (zod, @nexus/contracts) into one file so the desktop image needs only a
// Node binary, no node_modules (T135). Output: dist/env-agent.mjs.
import { build } from "esbuild";

await build({
  entryPoints: ["src/main.ts"],
  outfile: "dist/env-agent.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  minify: false,
  sourcemap: false,
  legalComments: "none",
});

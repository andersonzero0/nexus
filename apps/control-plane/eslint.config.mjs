import base from "@nexus/config/eslint";
// Spike scripts are throwaway evidence (see spikes/*/RESULT.md), not product code.
export default [{ ignores: ["spikes/**/*.mjs"] }, ...base];

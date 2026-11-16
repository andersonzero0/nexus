import js from "@eslint/js";
import tseslint from "typescript-eslint";

// Shared flat-config preset. `no-explicit-any` is an error; justify exceptions inline with
// `// eslint-disable-next-line @typescript-eslint/no-explicit-any -- <reason>`.
export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "**/coverage/**", "**/.turbo/**"] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: { allowDefaultProject: ["eslint.config.mjs"] }, tsconfigRootDir: process.cwd() },
    },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-imports": "off",
      "@typescript-eslint/no-extraneous-class": ["error", { allowWithDecorator: true }],
      // Constitution / R20: nothing may import Mastra enterprise paths.
      "no-restricted-imports": [
        "error",
        { patterns: [{ group: ["**/ee/*", "**/ee"], message: "Mastra ee/ paths are forbidden (R20)." }] },
      ],
    },
  },
);

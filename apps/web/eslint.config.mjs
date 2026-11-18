import base from "@nexus/config/eslint";

// Spec 002 import guards (ADR-0008). `no-restricted-imports` is a single rule per file, so every block repeats the
// shared Mastra `ee` pattern from the base preset and removes only its own exemption.
const EE = { group: ["**/ee/*", "**/ee"], message: "Mastra ee/ paths are forbidden (R20)." };
const LUCIDE = { group: ["lucide-react", "lucide-react/*"], message: "Import icons only through src/shared/ui/icons.ts." };
const PERSONALITY = { group: ["piixpal", "piixpal/*", "stick-it-up", "stick-it-up/*"], message: "Personality libraries are imported only inside src/shared/personality/." };
const CANVAS = { group: ["@xyflow/react", "@xyflow/react/*"], message: "React Flow is imported only inside src/features/workspace/." };

const restrict = (...patterns) => ({ "no-restricted-imports": ["error", { patterns }] });

// Semantic tokens only: no raw colors in feature code (tokens live in src/shared/theme/tokens.css).
const RAW_COLOR = "(?:^|[^\\w&/-])#[0-9a-fA-F]{3,8}\\b|\\b(?:oklch|oklab|rgba?|hsla?|hwb|lab|lch)\\(";
const NO_RAW_COLOR = [
  { selector: `Literal[value=/${RAW_COLOR}/]`, message: "Use a semantic token (var(--nx-*)) instead of a raw color." },
  { selector: `TemplateElement[value.raw=/${RAW_COLOR}/]`, message: "Use a semantic token (var(--nx-*)) instead of a raw color." },
];

export default [
  { ignores: ["scripts/**", "dist/**"] }, // build helper scripts are plain Node .mjs outside the TypeScript project
  ...base,
  { files: ["src/**/*.{ts,tsx}"], rules: restrict(EE, LUCIDE, PERSONALITY, CANVAS) },
  { files: ["src/shared/ui/icons.ts"], rules: restrict(EE, PERSONALITY, CANVAS) },
  { files: ["src/shared/personality/**/*.{ts,tsx}"], rules: restrict(EE, LUCIDE, CANVAS) },
  { files: ["src/features/workspace/**/*.{ts,tsx}"], rules: restrict(EE, LUCIDE, PERSONALITY) },
  { files: ["src/features/**/*.{ts,tsx}"], rules: { "no-restricted-syntax": ["error", ...NO_RAW_COLOR] } },
];

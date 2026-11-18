import { retentionCommand } from "./cli/retention.js";

const COMMANDS: Record<string, () => Promise<number>> = {
  "retention:run": retentionCommand,
};

async function main(): Promise<number> {
  const name = process.argv[2];
  const run = name ? COMMANDS[name] : undefined;
  if (!run) {
    console.error(`usage: pnpm nexus <command>\ncommands: ${Object.keys(COMMANDS).join(", ")}`);
    return 2;
  }
  return run();
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error("nexus command failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  },
);

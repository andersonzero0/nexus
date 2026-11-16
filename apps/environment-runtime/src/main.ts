// Environment runtime entry point. Sole holder of the Docker socket (research R1).
import { loadRuntimeConfig } from "./config.js";
import { startEnvironmentRuntime } from "./runtime.js";

const log = (line: string): void => { process.stderr.write(`${line}\n`); };
const runtime = await startEnvironmentRuntime(loadRuntimeConfig(), {}, log);
log(`nexus environment-runtime listening on ${runtime.socketPath}`);

const stop = (): void => { void runtime.close().finally(() => process.exit(0)); };
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

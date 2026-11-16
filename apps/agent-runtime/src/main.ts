// Agent runtime has no inbound port, DB credentials, Docker access, or adapter imports (Principle III).
import { loadRuntimeConfig } from "./config.js";
import { startRuntimeWorker } from "./worker/worker.js";

const runtime = startRuntimeWorker(loadRuntimeConfig());
const stop = (): void => { void runtime.close().finally(() => process.exit(0)); };
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

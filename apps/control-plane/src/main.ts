import { createApp } from "./bootstrap.js";
import { loadConfig } from "./infra/config/config.js";

// The control plane binds to loopback only (constitution Principle I; research R1).
async function main(): Promise<void> {
  const config = loadConfig();
  const app = await createApp(config);
  await app.listen(config.port, config.host);
  console.warn(`nexus control-plane listening on http://${config.host}:${String(config.port)}`);
}

main().catch((err: unknown) => {
  console.error("nexus control-plane failed to start:", err instanceof Error ? err.message : err);
  process.exit(1);
});

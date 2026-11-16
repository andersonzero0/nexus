import { loadConfig } from "./config.js";
import { FilterProxy } from "./filter-proxy.js";
import { createEnvAgentServer } from "./server.js";

const cfg = loadConfig();
const proxy = new FilterProxy(cfg.cdpPort);
await proxy.listen();
const server = createEnvAgentServer(cfg, { proxy });
server.listen(cfg.port, cfg.host, () => {
  process.stdout.write(`nexus env-agent listening on ${cfg.host}:${String(cfg.port)} (display ${cfg.display})\n`);
});
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}

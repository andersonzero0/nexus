// Host bridge entry point (M3, research R16). Exposes NOTHING until the control plane pushes the capabilities the user enabled.
import { loadBridgeConfig } from "./config.js";
import { startHostBridge } from "./runtime.js";

const bridge = await startHostBridge(loadBridgeConfig());
process.stderr.write(`nexus host-bridge listening on ${bridge.socketPath}\n`);

const stop = (): void => { void bridge.close().finally(() => process.exit(0)); };
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

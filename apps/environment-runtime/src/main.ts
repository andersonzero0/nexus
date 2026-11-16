// Environment runtime entry point. Sole holder of the Docker socket (research R1).
// HTTP over Unix socket $NEXUS_DATA/run/env-runtime.sock is added in User Story 2.
console.warn("nexus environment-runtime: server not implemented yet");

// Placeholder keep-alive so `pnpm dev` (turbo persistent tasks) does not report this unit as crashed.
// Replaced by the real worker/server when this unit is implemented.
setInterval(() => undefined, 2 ** 30);

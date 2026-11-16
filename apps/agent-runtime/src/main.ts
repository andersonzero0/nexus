// Agent runtime entry point. No inbound port, no DB credentials, no Docker access (research R1).
// The BullMQ worker, StepLoop and gateway client are added in User Story 1.
console.warn("nexus agent-runtime: worker not implemented yet");

// Placeholder keep-alive so `pnpm dev` (turbo persistent tasks) does not report this unit as crashed.
// Replaced by the real worker/server when this unit is implemented.
setInterval(() => undefined, 2 ** 30);

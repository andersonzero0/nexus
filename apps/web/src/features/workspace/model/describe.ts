import type { AgentBlock, Block, EnvironmentBlock, ResourceBlock, ResourcePort } from "./types";

/** Single source of the plain-language sentences screen readers and the outline use for blocks and ports (FR-025/026). */
const memory = (mb: number): string => (mb >= 1024 ? `${String(Math.round((mb / 1024) * 10) / 10)} GB` : `${String(mb)} MB`);
const cores = (n: number): string => `${String(n)} CPU ${n === 1 ? "core" : "cores"}`;

export function describePort(p: Pick<ResourcePort, "name" | "type" | "status" | "inUse" | "heldByUser" | "pendingApprovals">): string {
  const extras = [p.inUse ? "in use" : null, p.heldByUser ? "held by you" : null, p.pendingApprovals > 0 ? `${String(p.pendingApprovals)} waiting for approval` : null].filter((x): x is string => x !== null);
  return `${p.name} — ${[p.type, p.status, ...extras].join(", ")}`;
}

type Described = Omit<AgentBlock, "a11yLabel"> | Omit<EnvironmentBlock, "a11yLabel"> | Omit<ResourceBlock, "a11yLabel">;

export function describeBlock(b: Described | Block): string {
  switch (b.kind) {
    case "agent":
      return `${b.name}, agent, ${b.status}, model ${b.model ?? "not chosen"}, effort ${b.effort ?? "default"}`;
    case "environment": {
      const use = b.cpuPercent === null || b.memoryUsedMb === null ? "use unavailable" : `using ${String(b.cpuPercent)} % CPU and ${memory(b.memoryUsedMb)}`;
      const n = b.ports.length;
      return `${b.name}, machine, ${b.status}, ${b.os}, ${cores(b.cpuCores)}, ${memory(b.memoryMb)} memory, ${use}, ${String(n)} ${n === 1 ? "resource" : "resources"}`;
    }
    case "resource":
      return `${b.name} — ${b.type}, ${b.status}`;
  }
}

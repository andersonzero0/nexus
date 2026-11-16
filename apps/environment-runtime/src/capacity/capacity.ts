import { readFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import type { CapacityInsufficient, RuntimeCapacity } from "@nexus/contracts";

/** What the host offers; injectable so tests do not depend on the machine they run on. */
export interface HostResources {
  cpuCoresTotal(): number;
  memoryMbTotal(): number;
  /** Memory the kernel says can be used without swapping (MemAvailable). */
  memoryMbAvailable(): number;
}

export const nodeHostResources: HostResources = {
  cpuCoresTotal: () => cpus().length,
  memoryMbTotal: () => Math.floor(totalmem() / 1024 / 1024),
  memoryMbAvailable: () => {
    try {
      const m = /^MemAvailable:\s+(\d+) kB/m.exec(readFileSync("/proc/meminfo", "utf8"));
      if (m?.[1]) return Math.floor(Number(m[1]) / 1024);
    } catch {
      // fall through to a conservative figure
    }
    return Math.floor(totalmem() / 1024 / 1024 / 2);
  },
};

export interface Reservation {
  readonly cpuCores: number;
  readonly memoryMb: number;
}

/**
 * Capacity as the control plane sees it. `memoryMbAvailable` is the stricter of "total − reserved − host reserve" and the
 * kernel's own MemAvailable, so it never promises memory the host does not actually have; running environments are
 * counted by both terms, which errs on the side of refusing.
 */
export function computeCapacity(host: HostResources, reservations: readonly Reservation[], hostReserveMemoryMb: number): RuntimeCapacity {
  const cpuCoresReserved = reservations.reduce((a, r) => a + r.cpuCores, 0);
  const memoryMbReserved = reservations.reduce((a, r) => a + r.memoryMb, 0);
  const memoryMbTotal = host.memoryMbTotal();
  return {
    cpuCoresTotal: host.cpuCoresTotal(),
    cpuCoresReserved,
    memoryMbTotal,
    memoryMbAvailable: Math.max(0, Math.min(memoryMbTotal - memoryMbReserved - hostReserveMemoryMb, host.memoryMbAvailable())),
    memoryMbReserved,
  };
}

/** Returns the shortfall description when `request` does not fit, `undefined` when it does. */
export function capacityShortfall(cap: RuntimeCapacity, request: Reservation): CapacityInsufficient | undefined {
  const availableCpu = Math.max(0, cap.cpuCoresTotal - cap.cpuCoresReserved);
  if (request.cpuCores <= availableCpu && request.memoryMb <= cap.memoryMbAvailable) return undefined;
  return { requested: { cpuCores: request.cpuCores, memoryMb: request.memoryMb }, available: { cpuCores: availableCpu, memoryMb: cap.memoryMbAvailable } };
}

import type { BridgeCapability } from "@nexus/contracts";
import { hostCapabilityRevision } from "@nexus/domain";

/**
 * The host capabilities the user enabled, pushed by the control plane (`PUT /v1/capabilities`). This is the ONLY source
 * of authority in the bridge: an empty set exposes nothing (FR-031), and a resource that is removed or reconfigured
 * loses its running operations at once (FR-033, "disabling revokes mid-run").
 */
export class CapabilityStore {
  private byId = new Map<string, BridgeCapability>();
  private readonly running = new Map<string, Set<AbortController>>();
  private rev = hostCapabilityRevision([]);

  get revision(): string {
    return this.rev;
  }

  ids(): string[] {
    return [...this.byId.keys()];
  }

  get(resourceId: string): BridgeCapability | undefined {
    return this.byId.get(resourceId);
  }

  /** Replaces the whole set; returns the new revision. */
  replace(capabilities: readonly BridgeCapability[]): string {
    const next = new Map(capabilities.map((c) => [c.resourceId, c] as const));
    for (const [id, old] of this.byId) {
      const now = next.get(id);
      if (now === undefined || JSON.stringify(now) !== JSON.stringify(old)) this.abortRunning(id);
    }
    this.byId = next;
    this.rev = hostCapabilityRevision(capabilities);
    return this.rev;
  }

  /** Registers an operation on a resource; `end()` unregisters it. `signal` aborts when the capability is revoked or changed. */
  begin(resourceId: string): { readonly signal: AbortSignal; end(): void } {
    const controller = new AbortController();
    let set = this.running.get(resourceId);
    if (!set) {
      set = new Set();
      this.running.set(resourceId, set);
    }
    set.add(controller);
    return {
      signal: controller.signal,
      end: () => {
        set.delete(controller);
        if (set.size === 0) this.running.delete(resourceId);
      },
    };
  }

  private abortRunning(resourceId: string): void {
    for (const c of this.running.get(resourceId) ?? []) c.abort();
  }
}

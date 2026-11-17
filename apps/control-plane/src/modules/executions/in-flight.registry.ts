import { Injectable } from "@nestjs/common";

interface Op {
  readonly resourceId: string;
  readonly controller: AbortController;
  lostReason?: string;
}

/**
 * Resource operations the gateway is executing right now (T204). When the environment behind a resource stops or
 * dies, the platform aborts these calls instead of waiting for a socket timeout, and the gateway then reports why:
 * the agent gets a clear `RESOURCE_UNAVAILABLE` failure for the in-flight operation, never a hang or a silent drop.
 * In-memory on purpose: a control-plane restart already marks interrupted calls `outcome_unknown` (recovery).
 */
@Injectable()
export class InFlightOperations {
  private readonly ops = new Map<string, Op>();

  /** Registers a running operation; `end()` unregisters it and returns the reason it was aborted for, if any. */
  begin(invocationId: string, resourceId: string): { readonly controller: AbortController; end(): string | undefined } {
    const op: Op = { resourceId, controller: new AbortController() };
    this.ops.set(invocationId, op);
    return {
      controller: op.controller,
      end: () => {
        this.ops.delete(invocationId);
        return op.lostReason;
      },
    };
  }

  /** Aborts every in-flight operation on one of `resourceIds`; returns how many were running. */
  abortResources(resourceIds: readonly string[], reason: string): number {
    const wanted = new Set(resourceIds);
    let n = 0;
    for (const op of this.ops.values()) {
      if (!wanted.has(op.resourceId)) continue;
      op.lostReason = reason;
      op.controller.abort();
      n++;
    }
    return n;
  }
}

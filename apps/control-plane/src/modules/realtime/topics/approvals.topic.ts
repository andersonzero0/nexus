import type { ApprovalRequest } from "@nexus/contracts";
import type { RealtimeService } from "../realtime.service.js";

export interface ApprovalsTopicSource {
  pendingSnapshot(): Promise<ApprovalRequest[]>;
}

/** `approvals` topic (T193): snapshot of what is pending, then `approval.created` / `approval.decided` deltas. */
export function registerApprovalsTopic(realtime: RealtimeService, source: ApprovalsTopicSource): void {
  realtime.registerSnapshotProvider("approvals", async () => ({ items: await source.pendingSnapshot() }));
}

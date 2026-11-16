import { Inject, Injectable } from "@nestjs/common";
import { UserSettingsSchema, type UserSettings, type UserSettingsPatch } from "@nexus/contracts";
import { eq } from "drizzle-orm";
import { notFound } from "../../common/errors.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { userSettings } from "../../infra/db/schema/index.js";
import { AuditService } from "../audit/audit.service.js";

type Row = typeof userSettings.$inferSelect;

const toDto = (r: Row): UserSettings =>
  UserSettingsSchema.parse({
    monitoring_quality: r.monitoringQuality,
    resource_wait_limit_s: r.resourceWaitLimitS,
    approval_expiry_s: r.approvalExpiryS,
    retention_execution_days: r.retentionExecutionDays,
    retention_visual_days: r.retentionVisualDays,
    retention_model_capture_days: r.retentionModelCaptureDays,
    model_capture_enabled: r.modelCaptureEnabled,
  });

@Injectable()
export class SettingsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async get(ownerId: string): Promise<UserSettings> {
    const row = (await this.db.select().from(userSettings).where(eq(userSettings.ownerId, ownerId)).limit(1))[0];
    if (!row) throw notFound("Settings");
    return toDto(row);
  }

  async patch(ownerId: string, patch: UserSettingsPatch): Promise<UserSettings> {
    const set: Partial<typeof userSettings.$inferInsert> = { updatedAt: new Date() };
    if (patch.monitoring_quality !== undefined) set.monitoringQuality = patch.monitoring_quality;
    if (patch.resource_wait_limit_s !== undefined) set.resourceWaitLimitS = patch.resource_wait_limit_s;
    if (patch.approval_expiry_s !== undefined) set.approvalExpiryS = patch.approval_expiry_s;
    if (patch.retention_execution_days !== undefined) set.retentionExecutionDays = patch.retention_execution_days;
    if (patch.retention_visual_days !== undefined) set.retentionVisualDays = patch.retention_visual_days;
    if (patch.retention_model_capture_days !== undefined) set.retentionModelCaptureDays = patch.retention_model_capture_days;
    if (patch.model_capture_enabled !== undefined) set.modelCaptureEnabled = patch.model_capture_enabled;
    return this.db.transaction(async (tx) => {
      const rows = await tx.update(userSettings).set(set).where(eq(userSettings.ownerId, ownerId)).returning();
      const row = rows[0];
      if (!row) throw notFound("Settings");
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "settings.updated", targetKind: "settings", targetId: ownerId, outcome: "success", details: { changed: Object.keys(patch) } }, tx);
      return toDto(row);
    });
  }
}

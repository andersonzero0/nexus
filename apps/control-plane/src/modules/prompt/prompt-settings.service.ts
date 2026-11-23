import { Inject, Injectable } from "@nestjs/common";
import type { AgentPromptSettings, AgentPromptSettingsPatch } from "@nexus/contracts";
import { customCopyText } from "@nexus/domain";
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { agentPromptSettings, agents, basePromptVersions, tools } from "../../infra/db/schema/index.js";
import { AuditService } from "../audit/audit.service.js";
import { PromptContextService, type EffectivePromptSettings } from "./prompt-context.service.js";

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

/** Per-agent prompt settings (FR-014–FR-018, FR-039, FR-043, FR-048, FR-053): a lazily created row, `rev` concurrency, audit. */
@Injectable()
export class PromptSettingsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PromptContextService) private readonly context: PromptContextService,
  ) {}

  private async liveAgent(ownerId: string, agentId: string, db: DbOrTx = this.db): Promise<{ id: string; memoryMode: string }> {
    const row = (await db.select({ id: agents.id, memoryMode: agents.memoryMode }).from(agents).where(and(eq(agents.id, agentId), eq(agents.ownerId, ownerId), isNull(agents.deletedAt))).limit(1))[0];
    if (!row) throw notFound("Agent");
    return row;
  }

  private async view(s: EffectivePromptSettings, tx: DbOrTx): Promise<AgentPromptSettings> {
    const current = await this.context.currentBaseFor(tx);
    const published = (await tx.select({ publishedAt: basePromptVersions.publishedAt }).from(basePromptVersions).where(eq(basePromptVersions.version, current.version)).limit(1))[0];
    const newer =
      s.baseMode === "custom" && s.customBasedOnVersion !== null && current.version > s.customBasedOnVersion && current.version !== s.noticeDismissedVersion
        ? { version: current.version, publishedAt: (published?.publishedAt ?? new Date()).toISOString() }
        : null;
    return {
      baseMode: s.baseMode,
      customText: s.customText,
      customBasedOnVersion: s.customBasedOnVersion,
      currentDefaultVersion: current.version,
      newerDefault: newer,
      remindersEnabled: s.remindersEnabled,
      memory: { lessonReview: s.lessonReview, ceiling: s.memoryCeiling },
      tools: { selectionEnabled: s.toolSelectionEnabled, limitCount: s.toolLimitCount, limitTokens: s.toolLimitTokens, pinned: [...s.pinnedToolKeys] },
      rev: s.rev,
    };
  }

  async get(ownerId: string, agentId: string): Promise<AgentPromptSettings> {
    await this.liveAgent(ownerId, agentId);
    return this.view(await this.context.settingsFor(agentId), this.db);
  }

  private async assertAssignable(keys: readonly string[], tx: DbOrTx): Promise<void> {
    if (keys.length === 0) return;
    const found = await tx.select({ key: tools.key }).from(tools).where(and(inArray(tools.key, [...keys]), eq(tools.platformAid, false), eq(tools.enabled, true)));
    const bad = keys.filter((k) => !found.some((f) => f.key === k));
    if (bad.length > 0) {
      throw new NexusError("VALIDATION_FAILED", `Unknown or non-assignable tools: ${bad.join(", ")}`, { issues: [{ path: ["tools", "pinned"], message: `unknown or not assignable: ${bad.join(", ")}` }] });
    }
  }

  async patch(ownerId: string, agentId: string, patch: AgentPromptSettingsPatch): Promise<AgentPromptSettings> {
    return this.db.transaction(async (tx) => {
      const agent = await this.liveAgent(ownerId, agentId, tx);
      // the agent row serializes concurrent changes of its settings
      await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, agentId)).for("update");
      const before = await this.context.settingsFor(agentId, tx);
      const stored = (await tx.select({ id: agentPromptSettings.agentId }).from(agentPromptSettings).where(eq(agentPromptSettings.agentId, agentId)).limit(1))[0];
      if (patch.rev !== undefined && patch.rev !== before.rev) throw new NexusError("VERSION_CONFLICT", "The prompt settings changed since you loaded them. Reload and try again.", { context: { rev: before.rev } });
      if (patch.tools?.pinned) await this.assertAssignable(patch.tools.pinned, tx);

      const next: { -readonly [K in keyof EffectivePromptSettings]: EffectivePromptSettings[K] } = { ...before, pinnedToolKeys: [...before.pinnedToolKeys] };
      if (patch.baseMode !== undefined) next.baseMode = patch.baseMode;
      if (patch.customText !== undefined) {
        if (patch.customText.trim().length === 0 && (patch.baseMode ?? before.baseMode) === "custom") {
          throw new NexusError("CUSTOM_BASE_EMPTY", "A Custom base cannot be empty. Choose Off if you want the agent to receive no platform rules.", { issues: [{ path: ["customText"], message: "empty: choose Off instead" }] });
        }
        next.customText = patch.customText.trim().length === 0 ? null : patch.customText;
        if (next.customText !== null && before.customBasedOnVersion === null) next.customBasedOnVersion = (await this.context.currentBaseFor(tx)).version;
      }
      if (next.baseMode === "custom" && (next.customText === null || next.customText.trim().length === 0)) {
        if (patch.customText === undefined && before.customText === null) {
          // switching to Custom with no stored copy: start from a copy of the current default (FR-016)
          const current = await this.context.currentBaseFor(tx);
          next.customText = customCopyText({ version: current.version, publishedAt: "", core: current.core, memoryRules: current.memoryRules }, agent.memoryMode === "persistent");
          next.customBasedOnVersion = current.version;
        } else {
          throw new NexusError("CUSTOM_BASE_EMPTY", "A Custom base cannot be empty. Choose Off if you want the agent to receive no platform rules.", { issues: [{ path: ["customText"], message: "empty: choose Off instead" }] });
        }
      }
      if (patch.remindersEnabled !== undefined) next.remindersEnabled = patch.remindersEnabled;
      if (patch.memory?.lessonReview !== undefined) next.lessonReview = patch.memory.lessonReview;
      if (patch.memory?.ceiling !== undefined) next.memoryCeiling = patch.memory.ceiling;
      if (patch.tools?.selectionEnabled !== undefined) next.toolSelectionEnabled = patch.tools.selectionEnabled;
      if (patch.tools?.limitCount !== undefined) next.toolLimitCount = patch.tools.limitCount;
      if (patch.tools?.limitTokens !== undefined) next.toolLimitTokens = patch.tools.limitTokens;
      if (patch.tools?.pinned !== undefined) next.pinnedToolKeys = [...new Set(patch.tools.pinned)];

      const changed = (Object.keys(next) as Array<keyof EffectivePromptSettings>).filter((k) => k !== "rev" && JSON.stringify(next[k]) !== JSON.stringify(before[k]));
      if (changed.length === 0 && stored) return this.view(before, tx);
      const values = {
        baseMode: next.baseMode, customText: next.customText, customBasedOnVersion: next.customBasedOnVersion, remindersEnabled: next.remindersEnabled,
        lessonReview: next.lessonReview, memoryCeiling: next.memoryCeiling, toolSelectionEnabled: next.toolSelectionEnabled, toolLimitCount: next.toolLimitCount,
        toolLimitTokens: next.toolLimitTokens, pinnedToolKeys: [...next.pinnedToolKeys],
      };
      const rev = stored ? before.rev + 1 : 1;
      await tx.insert(agentPromptSettings).values({ agentId, ...values, rev }).onConflictDoUpdate({ target: agentPromptSettings.agentId, set: { ...values, rev, updatedAt: new Date() } });
      await this.audit.record({
        actorKind: "user", actorId: ownerId, action: "agent.prompt_settings_changed", targetKind: "agent", targetId: agentId, outcome: "success",
        details: { modeFrom: before.baseMode, modeTo: next.baseMode, changed, ...(next.customText !== null ? { customTextSha256: sha(next.customText) } : {}) },
      }, tx);
      return this.view({ ...next, rev }, tx);
    });
  }

  /** Hides the "a newer default exists" notice until the next version (FR-017). Idempotent. */
  async dismissNotice(ownerId: string, agentId: string): Promise<AgentPromptSettings> {
    return this.db.transaction(async (tx) => {
      await this.liveAgent(ownerId, agentId, tx);
      const before = await this.context.settingsFor(agentId, tx);
      const current = (await this.context.currentBaseFor(tx)).version;
      if (before.noticeDismissedVersion !== current) {
        await tx.insert(agentPromptSettings).values({ agentId, noticeDismissedVersion: current }).onConflictDoUpdate({ target: agentPromptSettings.agentId, set: { noticeDismissedVersion: current, updatedAt: new Date() } });
      }
      return this.view({ ...(await this.context.settingsFor(agentId, tx)) }, tx);
    });
  }
}

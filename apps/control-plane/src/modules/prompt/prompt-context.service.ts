import { Inject, Injectable } from "@nestjs/common";
import type { MemoryMode } from "@nexus/contracts";
import { currentBaseVersion, MEMORY_CEILING_DEFAULT, TOOL_LIMIT_COUNT_DEFAULT, TOOL_LIMIT_TOKENS_DEFAULT, type CardEntry } from "@nexus/domain";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { agentPromptSettings, agents, executions, basePromptVersions, environments, integrations, permissionGrants, resources, tools, userSettings } from "../../infra/db/schema/index.js";
import { ToolResolutionService, type ResolvedTool } from "../agents/tool-resolution.service.js";
import { MemoryService, type MemoryCandidate } from "../memory/memory.service.js";

/** Effective prompt settings of an agent: an absent row means every default (data-model `agent_prompt_settings`). */
export interface EffectivePromptSettings {
  readonly baseMode: "default" | "custom" | "off";
  readonly customText: string | null;
  readonly customBasedOnVersion: number | null;
  readonly noticeDismissedVersion: number | null;
  readonly remindersEnabled: boolean;
  readonly lessonReview: boolean;
  readonly memoryCeiling: number;
  readonly toolSelectionEnabled: boolean;
  readonly toolLimitCount: number;
  readonly toolLimitTokens: number;
  readonly pinnedToolKeys: readonly string[];
  readonly rev: number;
}

export const DEFAULT_PROMPT_SETTINGS: EffectivePromptSettings = {
  baseMode: "default",
  customText: null,
  customBasedOnVersion: null,
  noticeDismissedVersion: null,
  remindersEnabled: true,
  lessonReview: false,
  memoryCeiling: MEMORY_CEILING_DEFAULT,
  toolSelectionEnabled: true,
  toolLimitCount: TOOL_LIMIT_COUNT_DEFAULT,
  toolLimitTokens: TOOL_LIMIT_TOKENS_DEFAULT,
  pinnedToolKeys: [],
  rev: 1,
};

export interface OwnerProfile {
  readonly addressAs: string | null;
  readonly language: string | null;
  readonly timezone: string;
  readonly units: "metric" | "imperial" | null;
}

/** A published base version as stored (the platform may publish a newer one after boot; it applies to the next run). */
export interface BaseVersionRow {
  readonly version: number;
  readonly core: string;
  readonly memoryRules: string;
}

export interface PromptContext {
  readonly settings: EffectivePromptSettings;
  /** The highest published base version (Default mode follows it, FR-014). */
  readonly currentBase: BaseVersionRow;
  readonly profile: OwnerProfile;
  readonly cardEntries: readonly CardEntry[];
  /** Every tool assigned to the agent, with whether it is usable now (limited to a turn's frozen keys when given). */
  readonly resolved: readonly ResolvedTool[];
  /** Active notes of a persistent agent (never a pending one); empty otherwise. */
  readonly memoryCandidates: readonly MemoryCandidate[];
  /** `agents.memory_owner_rev` and `agents.version` at load time (frame key parts). */
  readonly memoryOwnerRev: number;
  readonly agentVersion: number;
}

export interface PromptContextRequest {
  readonly agentId: string;
  readonly ownerId: string;
  readonly memoryMode: MemoryMode;
  readonly resourceScope: readonly string[] | null;
  /** A conversation turn can only use what was frozen at its creation. */
  readonly frozenToolKeys?: ReadonlySet<string> | undefined;
}

/** The IANA zone of the host (the owner profile's fallback, FR-013). */
export const hostTimezone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** Loads every input of prompt assembly in the caller's transaction. Reads only; grants a run no authority. */
@Injectable()
export class PromptContextService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ToolResolutionService) private readonly toolResolution: ToolResolutionService,
    @Inject(MemoryService) private readonly memory: MemoryService,
  ) {}

  async settingsFor(agentId: string, tx: DbOrTx = this.db): Promise<EffectivePromptSettings> {
    const row = (await tx.select().from(agentPromptSettings).where(eq(agentPromptSettings.agentId, agentId)).limit(1))[0];
    if (!row) return DEFAULT_PROMPT_SETTINGS;
    return {
      baseMode: row.baseMode as EffectivePromptSettings["baseMode"],
      customText: row.customText,
      customBasedOnVersion: row.customBasedOnVersion,
      noticeDismissedVersion: row.noticeDismissedVersion,
      remindersEnabled: row.remindersEnabled,
      lessonReview: row.lessonReview,
      memoryCeiling: row.memoryCeiling,
      toolSelectionEnabled: row.toolSelectionEnabled,
      toolLimitCount: row.toolLimitCount,
      toolLimitTokens: row.toolLimitTokens,
      pinnedToolKeys: row.pinnedToolKeys,
      rev: row.rev,
    };
  }

  /** `max(version)` of `base_prompt_versions`; the code registry only before the seed has run. */
  async currentBaseFor(tx: DbOrTx = this.db): Promise<BaseVersionRow> {
    const row = (await tx.select().from(basePromptVersions).orderBy(desc(basePromptVersions.version)).limit(1))[0];
    if (row) return { version: row.version, core: row.coreText, memoryRules: row.memoryRulesText };
    const v = currentBaseVersion();
    return { version: v.version, core: v.core, memoryRules: v.memoryRules };
  }

  async baseVersionRow(version: number, tx: DbOrTx = this.db): Promise<BaseVersionRow | undefined> {
    const row = (await tx.select().from(basePromptVersions).where(eq(basePromptVersions.version, version)).limit(1))[0];
    return row ? { version: row.version, core: row.coreText, memoryRules: row.memoryRulesText } : undefined;
  }

  async profileFor(ownerId: string, tx: DbOrTx = this.db): Promise<OwnerProfile> {
    const s = (await tx.select().from(userSettings).where(eq(userSettings.ownerId, ownerId)).limit(1))[0];
    return {
      addressAs: s?.profileAddressAs ?? null,
      language: s?.profileLanguage ?? null,
      timezone: s?.profileTimezone ?? hostTimezone(),
      units: (s?.profileUnits as OwnerProfile["units"] | null | undefined) ?? null,
    };
  }

  /** Machine and resource names the agent can use (an active grant, a live resource, inside the run's scope). */
  async cardEntriesFor(agentId: string, resourceScope: readonly string[] | null, tx: DbOrTx = this.db): Promise<CardEntry[]> {
    const rows = await tx
      .select({ name: resources.name, type: resources.type, resourceId: resources.id, machineName: environments.name, usageNote: resources.usageNote, originKind: resources.originKind, originId: resources.originId })
      .from(permissionGrants)
      .innerJoin(resources, eq(resources.id, permissionGrants.resourceId))
      .leftJoin(environments, and(eq(resources.originKind, "environment"), eq(environments.id, resources.originId)))
      .where(and(eq(permissionGrants.agentId, agentId), isNull(permissionGrants.revokedAt), isNull(resources.deletedAt)));
    const inScope = rows.filter((r) => resourceScope === null || resourceScope.includes(r.resourceId));
    // integrations: what the server says about itself (sanitized at capture) and its first tools, for the card line
    const integrationIds = inScope.flatMap((r) => (r.originKind === "integration" && r.originId ? [r.originId] : []));
    const described = integrationIds.length === 0 ? [] : await tx.select({ id: integrations.id, derived: integrations.derivedDescription, use: integrations.useServerDescription }).from(integrations).where(inArray(integrations.id, integrationIds));
    const toolNames = integrationIds.length === 0 ? [] : await tx.select({ integrationId: tools.integrationId, name: tools.name }).from(tools).where(and(inArray(tools.integrationId, integrationIds), eq(tools.enabled, true))).orderBy(asc(tools.name));
    return inScope.map((r) => {
      const d = r.originKind === "integration" ? described.find((x) => x.id === r.originId) : undefined;
      return {
        name: r.name,
        type: r.type,
        machineName: r.machineName,
        ownerNote: r.usageNote,
        ...(r.originKind === "integration" && r.originId ? { integrationId: r.originId } : {}),
        ...(r.type === "mcp_server" ? { integration: { derivedLine: d?.derived ?? null, useServerDescription: d?.use ?? true, mainTools: toolNames.filter((t) => t.integrationId === r.originId).slice(0, 3).map((t) => t.name) } } : {}),
      };
    });
  }

  /** The resources an execution is scoped to (`executions.resource_scope`). */
  async executionScope(executionId: string, tx: DbOrTx = this.db): Promise<readonly string[]> {
    return (await tx.select({ scope: executions.resourceScope }).from(executions).where(eq(executions.id, executionId)).limit(1))[0]?.scope ?? [];
  }

  /**
   * What an execution may use right now (for `tools.find`): the same resolution as at claim, limited to a turn's frozen tools.
   * Nothing here widens access: an unassigned, disabled or ungranted tool is simply not `usable`.
   */
  async usableForExecution(executionId: string, tx: DbOrTx = this.db): Promise<{ resolved: ResolvedTool[]; conversationId: string | null } | undefined> {
    const e = (await tx.select({ agentId: executions.agentId, scope: executions.resourceScope, conversationId: executions.conversationId, snapshot: executions.agentSnapshot }).from(executions).where(eq(executions.id, executionId)).limit(1))[0];
    if (!e) return undefined;
    const agent = (await tx.select({ memoryMode: agents.memoryMode }).from(agents).where(eq(agents.id, e.agentId)).limit(1))[0];
    const resolved = await this.toolResolution.resolveForAgent(e.agentId, (agent?.memoryMode ?? "none") as MemoryMode, e.scope, tx);
    const frozen = e.snapshot.turnConfig ? new Set(e.snapshot.turnConfig.toolKeys) : undefined;
    return { resolved: frozen ? resolved.filter((r) => frozen.has(r.tool.key)) : resolved, conversationId: e.conversationId };
  }

  async load(req: PromptContextRequest, tx: DbOrTx = this.db): Promise<PromptContext> {
    const agentRow = (await tx.select({ rev: agents.memoryOwnerRev, version: agents.version }).from(agents).where(eq(agents.id, req.agentId)).limit(1))[0];
    const memoryCandidates = req.memoryMode === "persistent" ? await this.memory.activeCandidates(req.agentId, tx) : [];
    const [settings, currentBase, profile, cardEntries, resolved] = await Promise.all([
      this.settingsFor(req.agentId, tx),
      this.currentBaseFor(tx),
      this.profileFor(req.ownerId, tx),
      this.cardEntriesFor(req.agentId, req.resourceScope, tx),
      this.toolResolution.resolveForAgent(req.agentId, req.memoryMode, req.resourceScope ?? undefined, tx),
    ]);
    const frozen = req.frozenToolKeys;
    return { settings, currentBase, profile, cardEntries, resolved: frozen ? resolved.filter((r) => frozen.has(r.tool.key)) : resolved, memoryCandidates, memoryOwnerRev: agentRow?.rev ?? 0, agentVersion: agentRow?.version ?? 1 };
  }
}

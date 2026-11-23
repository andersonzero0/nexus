import { Injectable } from "@nestjs/common";
import { PromptLayerSizesSchema, ToolLeftOutSchema, ToolManifestEntrySchema, type PromptLayerSizes, type ReminderKind, type ToolLeftOut, type ToolManifestEntry } from "@nexus/contracts";
import { TOOLS_FIND_PER_RUN } from "@nexus/domain";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { DbOrTx } from "../../infra/db/client.js";
import { runPrompts } from "../../infra/db/schema/index.js";

/** A `run_prompts` row with its persisted JSON parsed by the contracts schemas (Principle V). */
export interface RunPrompt {
  readonly executionId: string;
  readonly baseMode: "default" | "custom" | "off";
  readonly baseVersion: number | null;
  readonly systemText: string;
  readonly layers: PromptLayerSizes;
  readonly memoryItemIds: readonly string[];
  readonly toolsSent: readonly ToolManifestEntry[];
  readonly toolKeysSent: readonly string[];
  readonly toolsLeftOut: readonly ToolLeftOut[];
  readonly toolsFound: readonly string[];
  readonly aids: readonly string[];
  readonly selectionActive: boolean;
  readonly reductions: readonly string[];
  readonly excerptChars: number;
  readonly remindersEnabled: boolean;
  readonly reminderSentAt: Date | null;
  readonly reminderKind: ReminderKind | null;
  readonly modelId: string;
  readonly contextWindow: number | null;
  readonly nameRejections: number;
  readonly permissionDenials: number;
  readonly recovered: boolean;
  readonly aggregated: boolean;
  readonly createdAt: Date;
}

export type NewRunPrompt = Omit<RunPrompt, "reminderSentAt" | "reminderKind" | "nameRejections" | "permissionDenials" | "recovered" | "aggregated" | "createdAt">;

const ToolsSentSchema = z.array(ToolManifestEntrySchema);
const LeftOutSchema = z.array(ToolLeftOutSchema);

function parse(row: typeof runPrompts.$inferSelect): RunPrompt {
  return {
    executionId: row.executionId,
    baseMode: row.baseMode as RunPrompt["baseMode"],
    baseVersion: row.baseVersion,
    systemText: row.systemText,
    layers: PromptLayerSizesSchema.parse(row.layers),
    memoryItemIds: row.memoryItemIds,
    toolsSent: ToolsSentSchema.parse(row.toolsSent),
    toolKeysSent: row.toolKeysSent,
    toolsLeftOut: LeftOutSchema.parse(row.toolsLeftOut),
    toolsFound: row.toolsFound,
    aids: row.aids,
    selectionActive: row.selectionActive,
    reductions: row.reductions,
    excerptChars: row.excerptChars,
    remindersEnabled: row.remindersEnabled,
    reminderSentAt: row.reminderSentAt,
    reminderKind: row.reminderKind as ReminderKind | null,
    modelId: row.modelId,
    contextWindow: row.contextWindow,
    nameRejections: row.nameRejections,
    permissionDenials: row.permissionDenials,
    recovered: row.recovered,
    aggregated: row.aggregated,
    createdAt: row.createdAt,
  };
}

/** Persistence of `run_prompts`. Imports no other module: the gateway and executions use it (layer rule). */
@Injectable()
export class RunPromptRepository {
  async insert(tx: DbOrTx, row: NewRunPrompt): Promise<void> {
    await tx.insert(runPrompts).values({
      executionId: row.executionId,
      baseMode: row.baseMode,
      baseVersion: row.baseVersion,
      systemText: row.systemText,
      layers: PromptLayerSizesSchema.parse(row.layers),
      memoryItemIds: [...row.memoryItemIds],
      toolsSent: ToolsSentSchema.parse(row.toolsSent),
      toolKeysSent: [...row.toolKeysSent],
      toolsLeftOut: LeftOutSchema.parse(row.toolsLeftOut),
      toolsFound: [...row.toolsFound],
      aids: [...row.aids],
      selectionActive: row.selectionActive,
      reductions: [...row.reductions],
      excerptChars: row.excerptChars,
      remindersEnabled: row.remindersEnabled,
      modelId: row.modelId,
      contextWindow: row.contextWindow,
    });
  }

  async findByExecution(tx: DbOrTx, executionId: string): Promise<RunPrompt | undefined> {
    const row = (await tx.select().from(runPrompts).where(eq(runPrompts.executionId, executionId)).limit(1))[0];
    return row ? parse(row) : undefined;
  }

  /** Appends keys found with `tools.find` (cap 8 per run); returns the keys that were actually added. */
  async appendToolsFound(tx: DbOrTx, executionId: string, keys: readonly string[]): Promise<string[]> {
    const current = (await tx.select({ found: runPrompts.toolsFound }).from(runPrompts).where(eq(runPrompts.executionId, executionId)).limit(1))[0]?.found ?? [];
    const fresh = keys.filter((k, i) => !current.includes(k) && keys.indexOf(k) === i).slice(0, Math.max(0, TOOLS_FIND_PER_RUN - current.length));
    if (fresh.length === 0) return [];
    await tx.update(runPrompts).set({ toolsFound: [...current, ...fresh] }).where(eq(runPrompts.executionId, executionId));
    return fresh;
  }

  async incrementNameRejections(tx: DbOrTx, executionId: string): Promise<void> {
    await tx.update(runPrompts).set({ nameRejections: sql`${runPrompts.nameRejections} + 1` }).where(eq(runPrompts.executionId, executionId));
  }

  async incrementPermissionDenials(tx: DbOrTx, executionId: string): Promise<void> {
    await tx.update(runPrompts).set({ permissionDenials: sql`${runPrompts.permissionDenials} + 1` }).where(eq(runPrompts.executionId, executionId));
  }

  /** A `succeeded` call after the reminder: the reminder worked. */
  async markRecovered(tx: DbOrTx, executionId: string): Promise<void> {
    await tx.update(runPrompts).set({ recovered: true }).where(and(eq(runPrompts.executionId, executionId), sql`${runPrompts.reminderSentAt} IS NOT NULL`));
  }

  /** At most one reminder per run: returns false when one was already sent. */
  async markReminder(tx: DbOrTx, executionId: string, kind: ReminderKind, at: Date): Promise<boolean> {
    const r = await tx.update(runPrompts).set({ reminderSentAt: at, reminderKind: kind }).where(and(eq(runPrompts.executionId, executionId), isNull(runPrompts.reminderSentAt))).returning({ id: runPrompts.executionId });
    return r.length === 1;
  }

  async markAggregated(tx: DbOrTx, executionId: string): Promise<boolean> {
    const r = await tx.update(runPrompts).set({ aggregated: true }).where(and(eq(runPrompts.executionId, executionId), eq(runPrompts.aggregated, false))).returning({ id: runPrompts.executionId });
    return r.length === 1;
  }
}

import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { ContextWindowSource, MemoryMode, ToolManifestEntry } from "@nexus/contracts";
import {
  dropLastGroup,
  assemblePrompt, rank, readFind, readRange, shortenText, TOOLS_FIND_PER_CALL, TOOLS_FIND_PER_RUN, cardReductionStep, customCopyText, describeResourceTypeLabel, fitCard, listCardLines, memoryReductionStep, renderContextLine, renderMemoryLayer, selectMemories, type MemoryLayer, type SelectedMemory,
  type AssembleResult, type ReductionStep,
} from "@nexus/domain";
import { NexusError } from "../../common/errors.js";
import { BLOB_STORE, type BlobStore } from "../../infra/blob/blob-store.js";
import { executions, toolInvocations } from "../../infra/db/schema/index.js";
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "../../infra/db/client.js";
import { MemoryService } from "../memory/memory.service.js";
import { PromptContextService, type EffectivePromptSettings, type PromptContext } from "./prompt-context.service.js";
import { decodeFrameKey, encodeFrameKey, PromptFramesRepository, type FrameKeyParts } from "./prompt-frames.repository.js";
import { RunPromptRepository, type RunPrompt } from "./run-prompt.repository.js";
import { aidManifest, buildToolOffer, manifestOf, type ToolOffer } from "./tool-offer.js";

export interface AssembleForClaimInput {
  readonly executionId: string;
  readonly agentId: string;
  readonly ownerId: string;
  readonly memoryMode: MemoryMode;
  readonly resourceScope: readonly string[];
  /** `start`: assemble and persist; `continue`: read the stored record. */
  readonly jobKind: "start" | "continue";
  /** The owner's text (a conversation turn uses the instructions frozen at its creation). */
  readonly instructions: string;
  /** A conversation turn can only use the tools frozen at its creation. */
  readonly frozenToolKeys?: ReadonlySet<string> | undefined;
  /** A handoff turn acts on nothing: base Off, instructions only, no tools (R24). */
  readonly handoff: boolean;
  /** Set for a conversation reply turn: its memory selection is kept stable across turns by a frame (FR-004). */
  readonly conversationId?: string | undefined;
  readonly modelId: string;
  readonly window: { readonly tokens: number | null; readonly source: ContextWindowSource | null };
  readonly firstUserEntry: string;
}

export interface AssembledForClaim {
  readonly system: string;
  readonly tools: ToolManifestEntry[];
  readonly reminders: boolean;
  readonly excerptChars: number;
}

export interface PreviewInput {
  readonly agentId: string;
  readonly ownerId: string;
  readonly memoryMode: MemoryMode;
  /** `null` = every resource the agent is granted (what a task run would be scoped to). */
  readonly resourceScope: readonly string[] | null;
  readonly instructions: string;
  readonly modelId: string;
  readonly window: { readonly tokens: number | null; readonly source: ContextWindowSource | null };
  readonly sampleText: string;
  /** What-if settings (the prompt test of an unsaved configuration). */
  readonly settingsOverride?: Partial<Pick<EffectivePromptSettings, "baseMode" | "customText" | "customBasedOnVersion">> | undefined;
}

export interface PromptPreview {
  readonly assembly: AssembleResult;
  /** Pins that cannot be offered (not usable), reported by the preview. */
  readonly unusablePins: readonly string[];
  readonly baseMode: "default" | "custom" | "off";
  readonly baseVersion: number | null;
  readonly tools: ToolManifestEntry[];
  /** Selection result: aids, reasons, left out tools (after any reduction). */
  readonly offer: ToolOffer;
  readonly settings: EffectivePromptSettings;
  /** The notes put into the memory layer, in order (after any reduction). */
  readonly memory: readonly SelectedMemory[];
}

/**
 * One pure assembly behind claim, preview and Test (SC-006). It reads, never widens authority: every tool call still goes
 * through the unchanged Tool Gateway checks.
 */
/** A platform aid refused its input (the gateway turns it into a `failed` tool response with this code and message). */
export class PromptAidError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "PromptAidError"; }
}

@Injectable()
export class PromptAssemblyService {
  constructor(
    @Inject(PromptContextService) private readonly context: PromptContextService,
    @Inject(RunPromptRepository) private readonly runPrompts: RunPromptRepository,
    @Inject(PromptFramesRepository) private readonly frames: PromptFramesRepository,
    @Inject(MemoryService) private readonly memory: MemoryService,
    @Inject(BLOB_STORE) private readonly blobs: BlobStore,
  ) {}

  /** Pure core shared by claim and preview. */
  private compose(ctx: PromptContext, input: Omit<PreviewInput, "agentId" | "ownerId" | "resourceScope" | "settingsOverride" | "sampleText"> & { handoff?: boolean; firstUserEntry: string }, now: Date, settingsOverride?: PreviewInput["settingsOverride"], memory: { layer: MemoryLayer | null; selected: readonly SelectedMemory[] } = { layer: null, selected: [] }, forcedTools?: { keys: readonly string[]; found: readonly string[] }, carryFound?: readonly string[]): PromptPreview {
    const settings: EffectivePromptSettings = settingsOverride ? { ...ctx.settings, ...settingsOverride } : ctx.settings;
    const persistent = input.memoryMode === "persistent";
    let baseMode: "default" | "custom" | "off" = input.handoff ? "off" : settings.baseMode;
    let baseText: string | null = null;
    let baseVersion: number | null = null;
    if (baseMode === "default") {
      const v = ctx.currentBase;
      baseText = customCopyText({ version: v.version, publishedAt: "", core: v.core, memoryRules: v.memoryRules }, persistent);
      baseVersion = v.version;
    } else if (baseMode === "custom") {
      if (settings.customText && settings.customText.trim().length > 0) {
        baseText = settings.customText;
        baseVersion = settings.customBasedOnVersion ?? ctx.currentBase.version;
      } else baseMode = "off";
    }
    const useBase = baseText !== null;
    const contextLine = renderContextLine({ now, timezone: ctx.profile.timezone, addressAs: ctx.profile.addressAs, language: ctx.profile.language, units: ctx.profile.units });
    const card = input.handoff ? null : fitCard(ctx.cardEntries);
    // the tools and aids: all usable tools within the owner's limits, else platform pins, owner pins and whole relevant groups (R13)
    const offer = buildToolOffer({ resolved: ctx.resolved, cards: ctx.cardEntries, handoff: input.handoff === true, persistent, request: input.firstUserEntry, windowTokens: input.window.tokens, settings, forced: forcedTools, carryFound, cardNeedsList: card?.needsResourcesList === true });
    const toolsSent: ToolManifestEntry[] = [...offer.tools, ...offer.aidManifests];
    const leftOut = offer.leftOut.map((l) => ({ key: l.key, reason: l.reason }));
    const aids = [...offer.aidKeys];
    const groupDrop: ReductionStep = (state) => {
      // window pressure, last resort: the lowest-ranked whole group of the tools sent goes (aids and memory pins stay)
      const keys = state.tools.sent.map((t) => (t as ToolManifestEntry).key).filter((k) => !aids.includes(k));
      const protectedKeys = new Set(keys.filter((k) => k.startsWith("memory.")));
      const drop = dropLastGroup(keys, (k) => offer.groupOf.get(k) ?? "utility", protectedKeys);
      if (!drop || drop.dropped === 0) return null;
      const keep = new Set(drop.keys);
      const dropped = keys.filter((k) => !keep.has(k));
      return { state: { ...state, tools: { sent: state.tools.sent.filter((t) => aids.includes((t as ToolManifestEntry).key) || keep.has((t as ToolManifestEntry).key)), leftOut: [...state.tools.leftOut, ...dropped.map((key) => ({ key, reason: "over_budget" as const }))], aids: state.tools.aids } }, label: `tool_groups_dropped:${String(dropped.length)}` };
    };
    const assembly = assemblePrompt({
      base: useBase ? { text: baseText as string, contextLine } : null,
      card: card?.text ?? null,
      // under window pressure: notes first (lowest rank), then card descriptions and entries
      reductionSteps: [memoryReductionStep(memory.selected), cardReductionStep(ctx.cardEntries), groupDrop],
      memory: memory.layer ? { text: memory.layer.text, refs: memory.layer.refs } : null,
      instructions: input.instructions,
      tools: { sent: toolsSent, leftOut, aids },
      window: input.window,
      firstUserEntry: input.firstUserEntry,
    });
    const usableKeys = new Set(ctx.resolved.filter((r) => r.usable).map((r) => r.tool.key));
    const sentKeys = new Set(assembly.toolsSent.map((t) => (t as ToolManifestEntry).key));
    const finalOffer: ToolOffer = { ...offer, tools: offer.tools.filter((t) => sentKeys.has(t.key)), leftOut: [...assembly.toolsLeftOut] };
    const withCardReductions: AssembleResult = card && card.reductions.length > 0 ? { ...assembly, reductions: [...card.reductions, ...assembly.reductions] } : assembly;
    const kept = new Set(withCardReductions.memoryRefs);
    return { assembly: withCardReductions, unusablePins: settings.pinnedToolKeys.filter((k) => !usableKeys.has(k)), baseMode: useBase ? baseMode : "off", baseVersion: useBase ? baseVersion : null, tools: finalOffer.tools, offer: finalOffer, settings, memory: memory.selected.filter((m) => kept.has(m.ref)) };
  }

  private tooLarge(a: AssembleResult, modelId: string, windowTokens: number | null): NexusError {
    return new NexusError("PROMPT_TOO_LARGE", "The agent's prompt does not fit the model's context window, even after every reduction. Shorten the instructions or choose a model with a larger window.", {
      context: { estimateTokens: a.estimateTokens, limitTokens: a.limitTokens, windowTokens, modelId },
    });
  }

  /**
   * Claim time. `start`: load, assemble, persist `run_prompts`, return the model-facing prompt. `continue`: return the stored
   * system text and the stored tool set, minus tools that are no longer usable. `undefined` = an execution that predates the
   * record (it keeps the pre-004 claim).
   */
  async assembleForClaim(tx: DbOrTx, input: AssembleForClaimInput, now: Date = new Date()): Promise<AssembledForClaim | undefined> {
    const stored = await this.runPrompts.findByExecution(tx, input.executionId);
    if (input.jobKind === "continue") {
      if (!stored) return undefined;
      return this.fromStored(tx, stored, input);
    }
    if (stored) return this.fromStored(tx, stored, input);
    const ctx = await this.context.load({ agentId: input.agentId, ownerId: input.ownerId, memoryMode: input.memoryMode, resourceScope: input.resourceScope, frozenToolKeys: input.frozenToolKeys }, tx);
    // a handoff turn acts on nothing and remembers nothing; a conversation reply keeps its memory selection stable between turns
    const memory: { layer: MemoryLayer | null; selected: SelectedMemory[]; forced?: { keys: readonly string[]; found: readonly string[] } | undefined; carry?: readonly string[] | undefined } = input.handoff
      ? { layer: null, selected: [] }
      : input.conversationId ? await this.frameMemory(tx, input.conversationId, ctx, input, now) : this.select(ctx, input.firstUserEntry);
    const p = this.compose(ctx, input, now, undefined, memory, memory.forced, memory.carry);
    if (!p.assembly.fits) throw this.tooLarge(p.assembly, input.modelId, input.window.tokens);
    const injected = p.memory.map((m) => m.id);
    const reminders = input.handoff ? false : p.settings.remindersEnabled;
    await this.runPrompts.insert(tx, {
      executionId: input.executionId,
      baseMode: p.baseMode,
      baseVersion: p.baseVersion,
      systemText: p.assembly.system,
      layers: { layers: p.assembly.layers.map((l) => ({ kind: l.kind, tokens: l.tokens })), totalTokens: p.assembly.totalTokens },
      memoryItemIds: injected,
      toolsSent: [...p.tools, ...p.assembly.toolsSent.filter((t) => p.assembly.aids.includes((t as ToolManifestEntry).key)).map((t) => t as ToolManifestEntry)],
      toolKeysSent: p.tools.map((t) => t.key),
      toolsLeftOut: [...p.assembly.toolsLeftOut],
      toolsFound: [],
      aids: [...p.assembly.aids],
      selectionActive: p.offer.selectionActive,
      reductions: [...p.assembly.reductions],
      excerptChars: p.assembly.excerptChars,
      remindersEnabled: reminders,
      modelId: input.modelId,
      contextWindow: input.window.tokens,
    });
    // the notes that reached the prompt were "used" (once per run or turn)
    await this.memory.recordInjection(tx, injected);
    // a conversation keeps its tool choice between turns: record it (and what `tools.find` added) in the frame
    if (input.conversationId && !input.handoff) await this.frames.setTools(tx, input.conversationId, p.offer.chosenKeys, memory.forced?.found ?? memory.carry ?? []);
    const offered = [...p.tools, ...p.assembly.toolsSent.filter((t) => p.assembly.aids.includes((t as ToolManifestEntry).key)).map((t) => t as ToolManifestEntry)];
    return { system: p.assembly.system, tools: offered, reminders, excerptChars: p.assembly.excerptChars };
  }

  /** The agent's notes for a request: BM25 within 10 items and 500 tokens (FR-032). Nothing when the agent has no active notes. */
  private select(ctx: PromptContext, query: string): { layer: MemoryLayer | null; selected: SelectedMemory[] } {
    const selected = selectMemories(query, ctx.memoryCandidates);
    return { layer: renderMemoryLayer(selected), selected };
  }

  private frameParts(ctx: PromptContext, now: Date): FrameKeyParts {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: ctx.profile.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
    const setup = createHash("sha256")
      .update(JSON.stringify([ctx.agentVersion, ctx.settings.rev, ctx.resolved.filter((r) => r.usable).map((r) => r.tool.key), ctx.cardEntries]))
      .digest("hex");
    return { setup, ownerRev: ctx.memoryOwnerRev, baseVersion: ctx.currentBase.version, day };
  }

  /**
   * The memory layer of a conversation turn (FR-004, R12): chosen from the conversation's FIRST message and kept byte-stable, so the prompt
   * prefix does not change between turns. It is re-selected only when the owner changed memory or an injected note stopped being active.
   * A new day or a new base version re-renders the context line only (that is not memory), and is recorded as the refresh reason.
   */
  private async frameMemory(tx: DbOrTx, conversationId: string, ctx: PromptContext, input: AssembleForClaimInput, now: Date): Promise<{ layer: MemoryLayer | null; selected: SelectedMemory[]; forced?: { keys: readonly string[]; found: readonly string[] } | undefined; carry?: readonly string[] | undefined }> {
    const parts = this.frameParts(ctx, now);
    const frame = await this.frames.find(tx, conversationId);
    const save = async (requestText: string, layer: MemoryLayer | null, selected: readonly SelectedMemory[], reason: string | null, builtAt?: Date): Promise<void> => {
      await this.frames.upsert(tx, {
        conversationId, frameKey: encodeFrameKey(parts), requestText, memoryItemIds: selected.map((s) => s.id), memoryLayerText: layer?.text ?? null, memoryOwnerRev: parts.ownerRev,
        toolKeys: ctx.resolved.filter((r) => r.usable).map((r) => r.tool.key), toolsFound: frame?.toolsFound ?? [], refreshReason: reason, ...(builtAt ? { builtAt } : {}),
      });
    };
    if (!frame) {
      const requestText = input.firstUserEntry.slice(0, 2000);
      const chosen = this.select(ctx, requestText);
      await save(requestText, chosen.layer, chosen.selected, null);
      return chosen;
    }
    const old = decodeFrameKey(frame.frameKey);
    const stillActive = await this.memory.activeIds(tx, frame.memoryItemIds);
    const inactive = frame.memoryItemIds.some((id) => !stillActive.has(id));
    const ownerChanged = old === undefined || old.ownerRev !== parts.ownerRev;
    if (ownerChanged || inactive) {
      const chosen = this.select(ctx, frame.requestText);
      await save(frame.requestText, chosen.layer, chosen.selected, ownerChanged ? "memory_changed" : "memory_item_inactive", frame.builtAt);
      // the tool choice follows its own key: kept while the setup is the same, else chosen again with what was found carried over
      return { ...chosen, ...(old?.setup === parts.setup ? { forced: { keys: frame.toolKeys, found: frame.toolsFound } } : { carry: frame.toolsFound }) };
    }
    // unchanged: the very same notes and the very same bytes
    const byId = new Map(ctx.memoryCandidates.map((c) => [c.itemId, c]));
    const selected: SelectedMemory[] = frame.memoryItemIds.flatMap((id) => { const c = byId.get(id); return c ? [{ ...c, score: 0 }] : []; });
    const layer: MemoryLayer | null = frame.memoryLayerText === null ? null : { text: frame.memoryLayerText, refs: selected.map((s) => s.ref), ids: selected.map((s) => s.id), tokens: Math.ceil(frame.memoryLayerText.length / 4) };
    const reason = old.day !== parts.day ? "date_changed" : old.baseVersion !== parts.baseVersion ? "base_changed" : old.setup !== parts.setup ? "tools_changed" : null;
    if (reason !== null || frame.refreshReason !== null) await save(frame.requestText, layer, selected, reason, frame.builtAt);
    return { layer, selected, ...(old.setup === parts.setup ? { forced: { keys: frame.toolKeys, found: frame.toolsFound } } : { carry: frame.toolsFound }) };
  }

  private async fromStored(tx: DbOrTx, stored: RunPrompt, input: AssembleForClaimInput): Promise<AssembledForClaim> {
    if (input.handoff) return { system: stored.systemText, tools: [], reminders: false, excerptChars: stored.excerptChars };
    const ctx = await this.context.load({ agentId: input.agentId, ownerId: input.ownerId, memoryMode: input.memoryMode, resourceScope: input.resourceScope, frozenToolKeys: input.frozenToolKeys }, tx);
    const usable = new Map(ctx.resolved.filter((r) => r.usable).map((r) => [r.tool.key, r]));
    const offered = new Set([...stored.toolKeysSent, ...stored.toolsFound]);
    // the same tools as at the start (plus what `tools.find` added), shortened the same way, minus any that stopped being usable
    const tools = [...usable.values()].filter((r) => offered.has(r.tool.key)).map((r) => manifestOf(r, stored.selectionActive));
    const aids = stored.aids.flatMap((k) => { const m = aidManifest(k); return m ? [m] : []; });
    return { system: stored.systemText, tools: [...tools, ...aids], reminders: stored.remindersEnabled, excerptChars: stored.excerptChars };
  }

  /**
   * `output.read` (platform aid, R16): a bounded chunk of a long output the model saw cut. The ref resolves only to invocations of this
   * execution or of the executions of the same conversation, still present (FR-057); anything else is `OUTPUT_REF_UNKNOWN`.
   */
  async readOutput(ctx: { executionId: string }, input: Record<string, unknown>, tx: DbOrTx): Promise<string> {
    const ref = typeof input["ref"] === "string" ? input["ref"] : "";
    const unknown = (): never => { throw new PromptAidError("OUTPUT_REF_UNKNOWN", `OUTPUT_REF_UNKNOWN: no output "${ref.slice(0, 20)}" in this run or conversation.`); };
    const run = await this.runPrompts.findByExecution(tx, ctx.executionId);
    const me = (await tx.select({ conversationId: executions.conversationId, ownerId: executions.ownerId, agentId: executions.agentId }).from(executions).where(eq(executions.id, ctx.executionId)).limit(1))[0];
    if (!run || !me) return unknown();
    const scope = me.conversationId
      ? and(eq(executions.conversationId, me.conversationId), eq(executions.ownerId, me.ownerId), eq(executions.agentId, me.agentId))
      : eq(executions.id, ctx.executionId);
    const hit = (await tx
      .select({ blobId: toolInvocations.resultBlobId })
      .from(toolInvocations)
      .innerJoin(executions, eq(executions.id, toolInvocations.executionId))
      .where(and(eq(toolInvocations.outputRef, ref), scope))
      .limit(1))[0];
    if (!hit?.blobId) return unknown();
    const text = await this.blobs.get(hit.blobId).then((b) => b.data.toString("utf8"), () => null);
    if (text === null) return unknown();
    const find = typeof input["find"] === "string" ? input["find"] : undefined;
    if (find !== undefined) return readFind(text, ref, find, run.excerptChars);
    const startLine = typeof input["startLine"] === "number" ? Math.max(1, Math.floor(input["startLine"])) : 1;
    const lineCount = typeof input["lineCount"] === "number" ? Math.min(400, Math.max(1, Math.floor(input["lineCount"]))) : 400;
    return readRange(text, ref, startLine, lineCount, run.excerptChars);
  }

  /**
   * `tools.find` (platform aid, R14): ranks the tools this run may use but was not offered, by what the model asks for, and offers up to
   * 5 of them from the next step (8 per run). Only usable tools can ever be returned: it reads the same resolution as the claim.
   */
  async findTools(ctx: { executionId: string }, input: Record<string, unknown>, tx: DbOrTx): Promise<{ text: string; added: ToolManifestEntry[] }> {
    const run = await this.runPrompts.findByExecution(tx, ctx.executionId);
    const exec = await this.context.usableForExecution(ctx.executionId, tx);
    if (!run || !exec) return { text: "No other tools match.", added: [] };
    const room = TOOLS_FIND_PER_RUN - run.toolsFound.length;
    if (room <= 0) return { text: `You already found the maximum of ${String(TOOLS_FIND_PER_RUN)} tools in this run.`, added: [] };
    const offered = new Set([...run.toolKeysSent, ...run.toolsFound]);
    const candidates = exec.resolved.filter((r) => r.usable && !offered.has(r.tool.key));
    const query = typeof input["query"] === "string" ? input["query"] : "";
    const ranked = rank(query, candidates.map((r, i) => ({ id: r.tool.key, ref: i + 1, type: "fact" as const, text: `${r.tool.key.replaceAll(/[._]/g, " ")} ${r.tool.description}`, lastConfirmedAt: 0 })))
      .filter((x) => x.score > 0)
      .slice(0, Math.min(TOOLS_FIND_PER_CALL, room));
    if (ranked.length === 0) return { text: "No other tools match.", added: [] };
    const addedKeys = await this.runPrompts.appendToolsFound(tx, ctx.executionId, ranked.map((x) => x.item.id));
    if (exec.conversationId) {
      const frame = await this.frames.find(tx, exec.conversationId);
      if (frame) await this.frames.setTools(tx, exec.conversationId, frame.toolKeys, [...new Set([...frame.toolsFound, ...addedKeys])]);
    }
    const byKey = new Map(candidates.map((r) => [r.tool.key, r]));
    const added = addedKeys.flatMap((k) => { const r = byKey.get(k); return r ? [manifestOf(r, true)] : []; });
    return { text: [...added.map((m) => `${m.key}: ${shortenText(m.description, 120)}`), "These tools are available from your next step."].join("\n"), added };
  }

  /**
   * `resources.list` (platform aid, FR-027): the in-scope resources of this run in the card's format, optionally narrowed by a type
   * label and a word. Reads only what the card could have shown; it never reaches outside the run's scope.
   */
  async listResources(ctx: { executionId: string; agentId: string }, input: Record<string, unknown>, tx: DbOrTx): Promise<string> {
    const scope = await this.context.executionScope(ctx.executionId, tx);
    const all = await this.context.cardEntriesFor(ctx.agentId, scope, tx);
    const type = typeof input["type"] === "string" ? input["type"].trim().toLowerCase() : "";
    const query = typeof input["query"] === "string" ? input["query"].trim().toLowerCase() : "";
    const filtered = all.filter((e) => (type === "" || e.type.toLowerCase() === type || describeResourceTypeLabel(e.type).toLowerCase() === type) && (query === "" || `${e.name} ${e.ownerNote ?? ""} ${e.machineName ?? ""}`.toLowerCase().includes(query)));
    return listCardLines(filtered) ?? "No resources match.";
  }

  /** Same pure call as a claim, nothing persisted (preview, Test and the conversation send guard). */
  async assembleForPreview(tx: DbOrTx, input: PreviewInput, now: Date = new Date()): Promise<PromptPreview> {
    const ctx = await this.context.load({ agentId: input.agentId, ownerId: input.ownerId, memoryMode: input.memoryMode, resourceScope: input.resourceScope }, tx);
    return this.compose(ctx, { ...input, firstUserEntry: input.sampleText }, now, input.settingsOverride, this.select(ctx, input.sampleText));
  }
}

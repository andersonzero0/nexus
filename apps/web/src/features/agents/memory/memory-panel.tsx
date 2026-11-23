import { Button } from "@heroui/react";
import { MEMORY_TYPES, type MemoryItem, type MemoryListQuery, type MemoryType } from "@nexus/contracts";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { ApiError } from "../../../shared/api/client";
import { ErrorState, LoadingState, QueryState } from "../../../shared/ui/states";
import { useAgentPromptSettings, useSavePromptSettings } from "../../prompt/api";
import { useAgentMemory, useApproveMemory, useBulkDeleteMemory, useClearMemory, useCreateMemory, useDeleteMemoryItem, useMemorySummary, usePatchMemory, useRejectMemory } from "./api";

const TYPE_LABEL: Record<MemoryType, string> = { preference: "Preference", lesson: "Lesson", fact: "Fact" };
const REASON_LABEL = { lesson_review: "waits for your review", verbatim_output: "copied from a tool's output" } as const;
const FIELD = "nx-field px-2 py-1";

/** Where a note came from, as a link when it points at something the owner can open. */
export function OriginCell({ item, agentId }: { item: MemoryItem; agentId: string }) {
  const { origin } = item;
  if (origin.kind === "owner") return <span>You{origin.conversationId || origin.executionId ? " (taught)" : ""}</span>;
  if (origin.conversationId) return <Link to="/" search={{ open: `agent:${agentId}`, conversation: origin.conversationId }} className="underline">A conversation</Link>;
  if (origin.executionId) return <Link to="/executions/$executionId" params={{ executionId: origin.executionId }} className="underline">A task run</Link>;
  return <span className="text-[var(--nx-ink-2)]">Unknown</span>;
}

const when = (iso: string | null): string => (iso ? new Date(iso).toLocaleDateString() : "never");

/** A note waiting for the owner: approve it, edit it and approve, or reject it. */
function ReviewRow({ item, agentId }: { item: MemoryItem; agentId: string }) {
  const approve = useApproveMemory(agentId);
  const reject = useRejectMemory(agentId);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.content);
  const [type, setType] = useState<MemoryType>(item.type);
  return (
    <li className="nx-card flex flex-col gap-2 p-3" data-testid="review-item">
      <p className="text-sm"><strong>{item.ref}</strong> · {TYPE_LABEL[item.type]} · <span className="text-[var(--nx-status-attention-ink)]">{item.pendingReason ? REASON_LABEL[item.pendingReason] : "waits for your review"}</span></p>
      {editing ? (
        <div className="flex flex-col gap-2">
          <label className="sr-only" htmlFor={`${item.id}-edit`}>Text of {item.ref}</label>
          <textarea id={`${item.id}-edit`} className={`${FIELD} min-h-16`} value={text} maxLength={4000} onChange={(e) => { setText(e.target.value); }} />
          <select aria-label={`Type of ${item.ref}`} className={`${FIELD} w-40`} value={type} onChange={(e) => { setType(e.target.value as MemoryType); }}>{MEMORY_TYPES.map((t) => (<option key={t} value={t}>{TYPE_LABEL[t]}</option>))}</select>
        </div>
      ) : <p className="whitespace-pre-wrap break-words text-sm">{item.content}</p>}
      <div className="flex flex-wrap gap-2">
        {editing ? (
          <>
            <Button size="sm" variant="primary" isDisabled={approve.isPending || text.trim() === ""} onPress={() => { approve.mutate({ id: item.id, body: { content: text.trim(), type } }); }}>Save and approve</Button>
            <Button size="sm" variant="secondary" onPress={() => { setEditing(false); setText(item.content); }}>Cancel</Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="primary" isDisabled={approve.isPending} onPress={() => { approve.mutate({ id: item.id }); }}>Approve</Button>
            <Button size="sm" variant="secondary" onPress={() => { setEditing(true); }}>Edit and approve</Button>
          </>
        )}
        <Button size="sm" variant="danger-soft" isDisabled={reject.isPending} onPress={() => { reject.mutate(item.id); }}>Reject</Button>
      </div>
      {approve.isError ? <ErrorState error={approve.error} title="Could not approve" /> : null}
      {reject.isError ? <ErrorState error={reject.error} title="Could not reject" /> : null}
    </li>
  );
}

function AddNote({ agentId }: { agentId: string }) {
  const id = useId();
  const create = useCreateMemory(agentId);
  const [text, setText] = useState("");
  const [type, setType] = useState<MemoryType>("fact");
  const message = create.error instanceof ApiError && create.error.code === "MEMORY_DUPLICATE" ? `That is already saved as ${refOf(create.error.context)}.` : create.error instanceof ApiError && create.error.code === "MEMORY_CEILING_REACHED" ? "Memory is full. Delete some notes first." : null;
  return (
    <form
      className="flex flex-col gap-2"
      aria-label="New note"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim() !== "") create.mutate({ content: text.trim(), type }, { onSuccess: () => { setText(""); } });
      }}
    >
      <label htmlFor={`${id}-text`} className="font-medium">Add a note</label>
      <textarea id={`${id}-text`} className={`${FIELD} min-h-16`} maxLength={4000} value={text} onChange={(e) => { setText(e.target.value); }} />
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Type of the new note" className={`${FIELD} w-40`} value={type} onChange={(e) => { setType(e.target.value as MemoryType); }}>{MEMORY_TYPES.map((t) => (<option key={t} value={t}>{TYPE_LABEL[t]}</option>))}</select>
        <Button type="submit" size="sm" variant="secondary" isDisabled={text.trim() === "" || create.isPending}>{create.isPending ? "Adding…" : "Add"}</Button>
      </div>
      {message ? <p role="alert" className="text-sm text-[var(--nx-status-danger)]">{message}</p> : create.isError ? <ErrorState error={create.error} title="Could not add the note" /> : null}
    </form>
  );
}

function Row({ item, agentId, selected, onSelect }: { item: MemoryItem; agentId: string; selected: boolean; onSelect: (on: boolean) => void }) {
  const patch = usePatchMemory(agentId);
  const del = useDeleteMemoryItem(agentId);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.content);
  return (
    <li className="nx-card flex flex-col gap-1 p-3" data-testid="memory-item">
      <div className="flex items-start gap-3">
        <input type="checkbox" className="mt-1" aria-label={`Select ${item.ref}`} checked={selected} onChange={(e) => { onSelect(e.target.checked); }} />
        <div className="min-w-0 flex-1">
          {editing ? (
            <textarea aria-label={`Text of ${item.ref}`} className={`${FIELD} min-h-16 w-full`} value={text} maxLength={4000} onChange={(e) => { setText(e.target.value); }} />
          ) : <p className="whitespace-pre-wrap break-words text-sm">{item.content}</p>}
          <p className="text-xs text-[var(--nx-ink-2)]">
            <strong>{item.ref}</strong> · {TYPE_LABEL[item.type]} · <OriginCell item={item} agentId={agentId} /> · {item.status === "pending" ? `pending: ${item.pendingReason ? REASON_LABEL[item.pendingReason] : "review"}` : "active"} · used {String(item.useCount)}×, last {when(item.lastUsedAt)} · last changed by {item.lastChangedBy}
            {item.stale.unused ? " · not used for a long time" : ""}{item.stale.unconfirmed ? " · fact not confirmed for a long time" : ""}
          </p>
        </div>
        <div className="flex gap-2">
          {editing ? (
            <>
              <Button size="sm" variant="primary" isDisabled={patch.isPending || text.trim() === ""} onPress={() => { patch.mutate({ id: item.id, body: { content: text.trim() } }, { onSuccess: () => { setEditing(false); } }); }}>Save</Button>
              <Button size="sm" variant="secondary" onPress={() => { setEditing(false); setText(item.content); }}>Cancel</Button>
            </>
          ) : (
            <Button size="sm" variant="secondary" aria-label={`Edit ${item.ref}`} onPress={() => { setEditing(true); }}>Edit</Button>
          )}
          <Button size="sm" variant="secondary" isDisabled={del.isPending} aria-label={`Delete ${item.ref}`} onPress={() => { del.mutate(item.id); }}>Delete</Button>
        </div>
      </div>
      {patch.isError ? <ErrorState error={patch.error} title="Could not save the note" /> : null}
      {del.isError ? <ErrorState error={del.error} title="Could not delete the note" /> : null}
    </li>
  );
}

/** The settings that belong to memory: review of lessons and the ceiling. Stored with the agent's prompt settings. */
function MemorySettings({ agentId }: { agentId: string }) {
  const settings = useAgentPromptSettings(agentId);
  const save = useSavePromptSettings(agentId);
  const [ceiling, setCeiling] = useState<string | null>(null);
  if (!settings.data) return null;
  const s = settings.data;
  const value = ceiling ?? String(s.memory.ceiling);
  const n = Number(value);
  const valid = Number.isInteger(n) && n >= 10 && n <= 1000;
  return (
    <div className="flex flex-col gap-2" data-testid="memory-settings">
      <label className="flex items-start gap-3">
        <input type="checkbox" role="switch" className="mt-1" checked={s.memory.lessonReview} disabled={save.isPending} onChange={(e) => { save.mutate({ memory: { lessonReview: e.target.checked } }); }} />
        <span><span className="font-medium">Review lessons before they are used</span><span className="block text-sm text-[var(--nx-ink-2)]">A lesson the agent saves waits for your approval and is not used until you approve it.</span></span>
      </label>
      <label className="flex flex-wrap items-center gap-2 text-sm">Keep at most
        <input type="number" min={10} max={1000} className={`${FIELD} w-24`} value={value} aria-invalid={!valid} onChange={(e) => { setCeiling(e.target.value); }} />
        notes
        <Button size="sm" variant="secondary" isDisabled={!valid || save.isPending || n === s.memory.ceiling} onPress={() => { save.mutate({ memory: { ceiling: n } }); }}>Save</Button>
      </label>
      {!valid ? <p role="alert" className="text-sm text-[var(--nx-status-danger)]">Use a number from 10 to 1,000.</p> : null}
      {save.isError ? <ErrorState error={save.error} title="Could not save the memory settings" /> : null}
    </div>
  );
}

/** What a persistent-memory agent remembers (spec 004 FR-042–FR-045): review, filters, add, edit, delete, bulk delete and clear. */
/** The ref a MEMORY_DUPLICATE error names. */
const refOf = (context: Record<string, unknown> | undefined): string => (typeof context?.["ref"] === "string" ? context["ref"] : "another note");

export function MemoryPanel({ agentId }: { agentId: string }) {
  const [filters, setFilters] = useState<MemoryListQuery>({});
  const memory = useAgentMemory(agentId, filters);
  const pending = useAgentMemory(agentId, { status: "pending" });
  const summary = useMemorySummary(agentId);
  const clear = useClearMemory(agentId);
  const bulk = useBulkDeleteMemory(agentId);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [confirmingBulk, setConfirmingBulk] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const full = summary.data !== undefined && summary.data.count >= summary.data.ceiling;
  const setFilter = (k: keyof MemoryListQuery, v: string): void => { setSelected(new Set()); setFilters((f) => ({ ...f, [k]: v === "" ? undefined : v })); };
  return (
    <section aria-label="Agent memory" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Memory{summary.data ? <span className="font-normal text-[var(--nx-ink-2)]"> · {String(summary.data.count)} of {String(summary.data.ceiling)} notes</span> : null}</h3>
        {memory.data && memory.data.length > 0 ? (
          confirmingClear ? (
            <span className="flex items-center gap-2 text-sm">
              Clear all notes?
              <Button size="sm" variant="danger" isDisabled={clear.isPending} onPress={() => { clear.mutate(undefined, { onSettled: () => { setConfirmingClear(false); } }); }}>Yes, clear</Button>
              <Button size="sm" variant="secondary" onPress={() => { setConfirmingClear(false); }}>No</Button>
            </span>
          ) : <Button size="sm" variant="danger-soft" onPress={() => { setConfirmingClear(true); }}>Clear memory</Button>
        ) : null}
      </div>
      {full ? <p role="status" className="text-sm text-[var(--nx-status-attention-ink)]" data-testid="ceiling-notice">Memory is full{summary.data.ceilingReachedAt ? ": the agent could not save a note" : ""}. Delete notes you no longer need, or raise the limit.</p> : null}
      <MemorySettings agentId={agentId} />

      {pending.data && pending.data.length > 0 ? (
        <section aria-label="Waiting for your review" className="flex flex-col gap-2" data-testid="review-list">
          <h4 className="font-medium">Waiting for your review ({String(pending.data.length)})</h4>
          <ul className="flex flex-col gap-2">{pending.data.map((i) => (<ReviewRow key={i.id} item={i} agentId={agentId} />))}</ul>
        </section>
      ) : null}

      <AddNote agentId={agentId} />

      <div className="flex flex-wrap items-center gap-3" role="group" aria-label="Filters">
        <label className="flex items-center gap-2 text-sm">Type
          <select className={FIELD} value={filters.type ?? ""} onChange={(e) => { setFilter("type", e.target.value); }}><option value="">All</option>{MEMORY_TYPES.map((t) => (<option key={t} value={t}>{TYPE_LABEL[t]}</option>))}</select>
        </label>
        <label className="flex items-center gap-2 text-sm">Status
          <select className={FIELD} value={filters.status ?? ""} onChange={(e) => { setFilter("status", e.target.value); }}><option value="">All</option><option value="active">Active</option><option value="pending">Waiting for review</option></select>
        </label>
        <label className="flex items-center gap-2 text-sm">Age
          <select className={FIELD} value={filters.stale ?? ""} onChange={(e) => { setFilter("stale", e.target.value); }}><option value="">All</option><option value="unused">Not used for a long time</option><option value="unconfirmed">Facts not confirmed for a long time</option></select>
        </label>
      </div>

      {selected.size > 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="bulk-bar">
          <span>{String(selected.size)} selected</span>
          {confirmingBulk ? (
            <>
              <span>Delete them for good?</span>
              <Button size="sm" variant="danger" isDisabled={bulk.isPending} onPress={() => { bulk.mutate([...selected], { onSettled: () => { setConfirmingBulk(false); setSelected(new Set()); } }); }}>Yes, delete</Button>
              <Button size="sm" variant="secondary" onPress={() => { setConfirmingBulk(false); }}>No</Button>
            </>
          ) : <Button size="sm" variant="danger-soft" onPress={() => { setConfirmingBulk(true); }}>Delete selected</Button>}
        </div>
      ) : null}

      <QueryState query={memory} isEmpty={(items) => items.length === 0} empty={{ title: "Nothing here", description: filters.type || filters.status || filters.stale ? "No notes match these filters." : "Notes the agent saves, or you add, appear here." }} loadingLabel="Loading memory…">
        {(items) => (
          <ul className="flex flex-col gap-2" aria-label="Memory notes">
            {items.map((item) => (
              <Row key={item.id} item={item} agentId={agentId} selected={selected.has(item.id)} onSelect={(on) => { setSelected((s) => { const n = new Set(s); if (on) n.add(item.id); else n.delete(item.id); return n; }); }} />
            ))}
          </ul>
        )}
      </QueryState>
      {clear.isError ? <ErrorState error={clear.error} title="Could not clear memory" /> : null}
      {bulk.isError ? <ErrorState error={bulk.error} title="Could not delete the notes" /> : null}
      {summary.isPending ? <LoadingState label="Loading memory summary…" /> : null}
    </section>
  );
}

import { Button } from "@heroui/react";
import type { EnvironmentSummary, ExecutionEvent } from "@nexus/contracts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useEnvironment, useEnvironmentAction } from "../environments/api";
import { LiveView } from "../monitor/live-view";
import { useTakeControlState } from "../monitor/take-control";

/** True once the agent asked for a `desktop.*` tool in this turn (a turn is an execution, so its events carry the turn id). */
export function shouldOpenScreen(events: ReadonlyArray<ExecutionEvent>, turnId: string): boolean {
  return events.some((e) => e.type === "tool.requested" && e.executionId === turnId && e.payload.toolKey.startsWith("desktop."));
}

/** One machine's screen: the live view, or why there is none. Taking control stays in `LiveView`; Expand brings its controls. */
function Screen({ machine, status, resolution, desktopId, held, expanded, onClose }: { machine: EnvironmentSummary; status: string | undefined; resolution: { width: number; height: number } | null; desktopId: string | null; held: boolean; expanded: boolean; onClose: () => void }) {
  const start = useEnvironmentAction("start");
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="screen-panel">
      {status === "running" ? (
        <LiveView key={machine.id} environmentId={machine.id} desktopResourceId={desktopId} input={null} resolution={resolution} compact={!expanded} />
      ) : status === undefined ? null : status === "stopped" || status === "failed" ? (
        <div className="flex flex-col items-start gap-2 border border-[var(--nx-line)] p-4" style={{ borderRadius: "var(--nx-radius-md)" }}>
          <p className="font-medium">Machine stopped</p>
          <Button size="sm" variant="secondary" isDisabled={start.isPending} onPress={() => { start.mutate(machine.id); }}>Start</Button>
        </div>
      ) : (
        <p role="status" className="text-[var(--nx-ink-2)]">Machine is {status}…</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" isDisabled={held} onPress={onClose}>Close screen</Button>
        {held ? <span className="text-sm text-[var(--nx-ink-2)]">Hand control back to the agent before closing.</span> : null}
      </div>
    </div>
  );
}

/**
 * The chat with the screen of a machine its agent can use. From 1280 px the screen sits beside the chat; narrower, a Screen tab sits above
 * it. The chat is always the same element in the same place, so its log, draft and scroll survive the machines arriving, switching tabs and
 * crossing the breakpoint. It opens when the agent first uses the desktop (`openRequested`) or when Home picked a machine, and stays open
 * when the turn ends. While the person holds control nothing can hide the screen: Close, the machine picker and the Chat tab are locked.
 */
export function ScreenPanel({ machines, openRequested, initialMachineId, wide, onClose, children }: { machines: ReadonlyArray<EnvironmentSummary>; openRequested: boolean; initialMachineId?: string | undefined; wide: boolean; onClose?: () => void; children: ReactNode }) {
  const [open, setOpen] = useState(openRequested);
  const [tab, setTab] = useState<"chat" | "screen">("chat");
  const [expanded, setExpanded] = useState(false);
  const [machineId, setMachineId] = useState(initialMachineId ?? "");
  const machine = machines.find((m) => m.id === machineId) ?? machines[0];
  const env = useEnvironment(machine?.id ?? null);
  const desktopId = env.data?.resources.find((r) => r.type === "desktop")?.id ?? null;
  const held = useTakeControlState(desktopId).held;
  // only the moment it starts asking opens the screen: closing it mid-turn must stick
  useEffect(() => { if (openRequested) setOpen(true); }, [openRequested]);
  // a machine asked for in the link opens once, and only when this agent can really use it (the list may arrive after the chat)
  const asked = useRef(false);
  const askedAvailable = initialMachineId !== undefined && machines.some((m) => m.id === initialMachineId);
  useEffect(() => {
    if (asked.current || !askedAvailable) return;
    asked.current = true;
    setOpen(true);
    setTab("screen");
  }, [askedAvailable]);

  const close = (): void => { setOpen(false); setExpanded(false); setTab("chat"); onClose?.(); };
  const showScreen = machine !== undefined && open && (wide || tab === "screen");
  const head = machine ? (
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="text-sm font-medium">Screen</h2>
      {machines.length > 1 ? (
        <select aria-label="Machine screen" value={machine.id} disabled={held} onChange={(e) => { setMachineId(e.target.value); }} className="nx-field p-1 text-sm">
          {machines.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      ) : <span className="text-sm text-[var(--nx-ink-2)]">{machine.name}</span>}
      <Button size="sm" variant="secondary" aria-pressed={expanded} className="ml-auto" onPress={() => { setExpanded((v) => !v); }}>Expand</Button>
    </div>
  ) : null;
  const screen = machine && showScreen ? (
    <>
      {head}
      <Screen machine={machine} status={env.data?.status} resolution={env.data?.resolution ?? null} desktopId={desktopId} held={held} expanded={expanded} onClose={close} />
    </>
  ) : null;
  const narrowChatHidden = !wide && showScreen;

  // Same slots in every layout (tablist, narrow screen, chat, side screen), so React never remounts the chat when the layout changes.
  return (
    <div className={machine && wide && showScreen ? "grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-4" : "flex min-h-0 flex-1 flex-col gap-2"}>
      {machine && !wide ? (
        <div role="tablist" aria-label="Chat and screen" className="flex shrink-0 gap-1 px-4">
          {(["chat", "screen"] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} disabled={t === "chat" && held} className={`px-3 py-1.5 text-sm ${tab === t ? "border-b-2 border-[var(--nx-accent)] font-medium" : "text-[var(--nx-ink-2)]"}`} onClick={() => { setTab(t); if (t === "screen") setOpen(true); }}>
              {t === "chat" ? "Chat" : "Screen"}
              {t === "screen" && open && tab === "chat" ? <span className="ml-1 text-xs text-[var(--nx-ink-2)]">in use</span> : null}
            </button>
          ))}
        </div>
      ) : null}
      {!wide && screen ? <div className="flex flex-col gap-2 px-4">{screen}</div> : null}
      <div className={narrowChatHidden ? "hidden" : "flex min-h-0 min-w-0 flex-1 flex-col"}>
        {machine && wide && !showScreen ? <div className="flex shrink-0 justify-end px-4"><Button size="sm" variant="secondary" onPress={() => { setOpen(true); }}>Show screen</Button></div> : null}
        {children}
      </div>
      {wide && screen ? <aside aria-label="Machine screen" className="flex min-w-0 flex-col gap-2 py-3 pr-4">{screen}</aside> : null}
    </div>
  );
}

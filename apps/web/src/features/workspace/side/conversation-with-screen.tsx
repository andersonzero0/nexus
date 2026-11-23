import { Button } from "@heroui/react";
import { useState, type ReactNode } from "react";
import { LiveView } from "../../monitor/live-view";
import { screenLayout, SPLIT_MIN_WIDTH, type ScreenLayout } from "../model/screen-view";
import type { EnvironmentBlock } from "../model/types";

const KEY = "nexus.conversationScreen";
const remembered = (): boolean => {
  try { return window.localStorage.getItem(KEY) === "on"; } catch { return false; }
};
const remember = (on: boolean): void => {
  try { window.localStorage.setItem(KEY, on ? "on" : "off"); } catch { /* a per-viewer convenience only */ }
};

/** Side by side the chat takes the full height and scrolls inside; stacked, the screen keeps its size and the chat gets the rest. */
const GRID: Record<ScreenLayout, string> = {
  stacked: "flex min-h-0 flex-1 flex-col gap-3",
  split: "grid min-h-0 flex-1 grid-cols-[minmax(0,7fr)_minmax(0,5fr)] grid-rows-[minmax(0,1fr)] gap-3",
  maximized: "grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(340px,32%)] grid-rows-[minmax(0,1fr)] gap-3",
};

/**
 * The chat with, optionally, the live screen of a machine the agent can use (view only: taking control stays in the machine
 * panel). Stacked in a narrow panel, side by side in a wide one, and "maximized" gives the screen the whole workspace width.
 * Always fills the height of the panel: the messages scroll inside and the composer stays at the bottom.
 */
export function ConversationWithScreen({ machines, panelWidth, maximized, onMaximize, onWiden, children }: { machines: readonly EnvironmentBlock[]; panelWidth: number; maximized: boolean; onMaximize: (on: boolean) => void; onWiden: () => void; children: ReactNode }) {
  const [on, setOn] = useState(remembered);
  const [machineId, setMachineId] = useState<string | null>(null);
  const machine = machines.find((m) => m.id === machineId) ?? machines[0];
  const chat = <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>;
  if (!machine) {
    return <div className="flex min-h-0 flex-1 flex-col" data-fill="conversation" data-testid="conversation-with-screen" data-layout="stacked">{chat}</div>;
  }
  const layout = on ? screenLayout(panelWidth, maximized) : "stacked";
  const desktop = machine.ports.find((p) => p.type === "desktop");

  const toggle = (): void => {
    const next = !on;
    setOn(next);
    remember(next);
    if (next && panelWidth < SPLIT_MIN_WIDTH) onWiden();
    if (!next) onMaximize(false);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-fill="conversation" data-testid="conversation-with-screen" data-layout={layout}>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" aria-pressed={on} onPress={toggle}>{on ? "Hide screen" : "Show screen"}</Button>
        {on ? (
          <Button size="sm" variant="secondary" aria-pressed={maximized} onPress={() => { onMaximize(!maximized); }}>{maximized ? "Restore size" : "Maximize screen"}</Button>
        ) : null}
        {on && machines.length > 1 ? (
          <select aria-label="Machine screen" value={machine.id} onChange={(e) => { setMachineId(e.target.value); }} className="nx-field p-1 text-sm">
            {machines.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        ) : on ? <span className="text-sm text-[var(--nx-ink-2)]">{machine.name}</span> : null}
      </div>
      <div className={GRID[layout]}>
        {on ? (
          <div className={layout === "stacked" ? "min-w-0 shrink-0" : "min-h-0 min-w-0 overflow-y-auto"} data-testid="screen-pane" style={maximized ? { maxWidth: "calc((100vh - 17rem) * 16 / 9)" } : layout === "stacked" ? { maxWidth: "calc(32vh * 16 / 9)" } : undefined}>
            <LiveView key={machine.id} environmentId={machine.id} desktopResourceId={desktop?.resourceId ?? null} input={null} resolution={null} compact />
          </div>
        ) : null}
        {chat}
      </div>
    </div>
  );
}

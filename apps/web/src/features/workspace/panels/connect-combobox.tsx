import { useMemo } from "react";
import { CommandPalette, type PaletteItem } from "../../../shared/ui/command-palette";
import type { WorkspaceData } from "../data/use-workspace-data";
import type { ConnectDraft } from "./connect-panel";

/** What the keyboard `C` was pressed on: an agent, a machine, one of its ports, or a standalone resource. */
export type ConnectSource = { readonly kind: "agent"; readonly agentId: string } | { readonly kind: "target"; readonly targetKey: string; readonly focusResourceId?: string | undefined };

/** "Connect to…": the keyboard route to everything a drag does — compatible counterparts listed by name; machines as "{Machine} — all resources". */
export function ConnectCombobox({ source, data, onPick, onClose }: { source: ConnectSource | null; data: WorkspaceData; onPick: (draft: ConnectDraft) => void; onClose: () => void }) {
  const items = useMemo<PaletteItem[]>(() => {
    if (!source) return [];
    if (source.kind === "agent") {
      const agentId = source.agentId;
      const out: PaletteItem[] = [];
      for (const b of data.blocks) {
        if (b.kind === "environment") {
          out.push({ id: b.key, label: `${b.name} — all resources`, hint: "Machine", group: "Machines", onSelect: () => { onPick({ agentId, targetKey: b.key }); } });
          for (const p of b.ports) out.push({ id: `port:${p.resourceId}`, label: p.name, hint: `${p.type} on ${b.name}`, group: "Resources", onSelect: () => { onPick({ agentId, targetKey: b.key, focusResourceId: p.resourceId }); } });
        } else if (b.kind === "resource") {
          out.push({ id: b.key, label: b.name, hint: b.type, group: "Resources", onSelect: () => { onPick({ agentId, targetKey: b.key }); } });
        }
      }
      return out;
    }
    return data.agents.map((a) => ({ id: a.id, label: a.name, hint: "Agent", group: "Agents", onSelect: () => { onPick({ agentId: a.id, targetKey: source.targetKey, focusResourceId: source.focusResourceId }); } }));
  }, [source, data.blocks, data.agents, onPick]);
  return <CommandPalette open={source !== null} onClose={onClose} items={items} title="Connect to…" />;
}

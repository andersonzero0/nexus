import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { useAgents } from "../features/agents/api";
import { CommandPalette, type PaletteItem } from "../shared/ui/command-palette";
import { PLACES } from "./sections";

/** Search NEXUS: jump to any place or tab, or to an agent by name. */
export function GlobalSearch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const agents = useAgents().data;
  const items = useMemo<PaletteItem[]>(() => {
    const go = (to: string) => () => { void navigate({ to }); };
    const places = PLACES.flatMap((place) => [
      { id: `place:${place.id}`, label: place.label, group: "Go to", onSelect: go(place.to) },
      ...(place.tabs ?? []).filter((tab) => tab.to !== place.to).map((tab) => ({ id: `tab:${tab.to}`, label: tab.label, hint: place.label, group: "Go to", onSelect: go(tab.to) })),
    ]);
    const agentItems = (agents ?? []).map((a) => ({ id: `agent:${a.id}`, label: a.name, hint: a.status, group: "Agents", onSelect: go("/agents") }));
    return [...places, ...agentItems];
  }, [agents, navigate]);
  return <CommandPalette open={open} onClose={onClose} items={items} title="Search NEXUS" />;
}

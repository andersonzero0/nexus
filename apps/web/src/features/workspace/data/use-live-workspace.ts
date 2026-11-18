import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useWs } from "../../../app/providers";
import { useAnnounce } from "../../../shared/a11y/announcer";
import { celebrate } from "../../../shared/personality/celebrate";
import { statusEntry } from "../../../shared/ui/status-vocabulary";
import type { ConnectionState } from "../../../shared/ws/client";
import { AGENTS_KEY } from "../../agents/api";
import { environmentKeys, useEnvironmentsLive } from "../../environments/api";
import { grantKeys } from "../../permissions/api";
import { resourceKeys, useResourcesLive } from "../../resources/api";
import type { Block } from "../model/types";

/** data-model §2.6: `stale ⇒` banner, approve/reject and connection edits disabled. */
export interface WorkspaceSyncState {
  readonly ws: ConnectionState;
  readonly stale: boolean;
}

const WORKSPACE_KEYS = [AGENTS_KEY, environmentKeys.list, environmentKeys.templates, resourceKeys.list, grantKeys.active] as const;

/**
 * Live updates for the canvas: the `environments` and `resources` topics (status, utilization, removal) through the fan-out
 * `NexusWs`, a refetch of every workspace query after each reconnect, and the sync state. The refresh itself reuses the feature hooks
 * so the lists and the canvas always share one cache.
 */
export function useLiveWorkspace(): WorkspaceSyncState {
  const ws = useWs();
  const qc = useQueryClient();
  useEnvironmentsLive();
  useResourcesLive();
  const [state, setState] = useState<ConnectionState>(ws.state);
  const [refreshing, setRefreshing] = useState(false);
  const wasOpen = useRef(ws.state === "open");

  useEffect(
    () =>
      ws.onState((next) => {
        setState(next);
        if (next === "open" && !wasOpen.current) {
          // coming back: whatever changed while we were away is fetched again before the canvas is trusted
          setRefreshing(true);
          void Promise.all(WORKSPACE_KEYS.map((queryKey) => qc.refetchQueries({ queryKey }))).finally(() => {
            setRefreshing(false);
          });
        }
        wasOpen.current = next === "open";
      }),
    [ws, qc],
  );
  return { ws: state, stale: state !== "open" || refreshing };
}

const kindLabel = (b: Block): string => (b.kind === "agent" ? "Agent" : b.kind === "environment" ? "Machine" : "Resource");

/** Polite announcements for blocks that appear, disappear or change state (throttled and coalesced by the announcer). */
export function useWorkspaceAnnouncements(blocks: readonly Block[], ready: boolean): void {
  const { polite } = useAnnounce();
  const previous = useRef<Map<string, Block> | null>(null);
  useEffect(() => {
    if (!ready) return;
    const now = new Map(blocks.map((b) => [b.key, b] as const));
    const before = previous.current;
    previous.current = now;
    if (!before) return; // first load is not an event
    for (const [key, b] of now) {
      const old = before.get(key);
      if (!old) polite(`${kindLabel(b)} ${b.name} added`);
      else if (b.kind === "environment" && old.kind === "environment" && b.status !== old.status) {
        const reason = b.status === "failed" && b.statusReason ? `: ${b.statusReason}` : "";
        polite(`${b.name} is ${statusEntry("environment", b.status).label}${reason}`);
        if (b.status === "running") celebrate("environment");
      }
    }
    for (const [key, b] of before) if (!now.has(key)) polite(`${kindLabel(b)} ${b.name} removed`);
  }, [blocks, ready, polite]);
}

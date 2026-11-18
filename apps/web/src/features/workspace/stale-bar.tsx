import { useEffect, useRef } from "react";
import { useAnnounce } from "../../shared/a11y/announcer";
import { StatusIcons } from "../../shared/ui/icons";

/** Shown while the live connection is down or catching up: what is on screen may be out of date (data-model §2.6). */
export function StaleBar({ stale }: { stale: boolean }) {
  const { polite } = useAnnounce();
  const was = useRef(stale);
  useEffect(() => {
    if (stale !== was.current) polite(stale ? "Workspace is out of date, reconnecting" : "Workspace is up to date");
    was.current = stale;
  }, [stale, polite]);
  if (!stale) return null;
  return (
    <p data-testid="workspace-stale" role="status" className="flex items-center gap-2 rounded-[var(--nx-radius-md)] border border-[var(--nx-status-attention)] bg-[var(--nx-status-attention-soft)] px-3 py-1.5 text-sm text-[var(--nx-status-attention-ink)]">
      <StatusIcons.restarting size="sm" />
      Out of date — reconnecting
    </p>
  );
}

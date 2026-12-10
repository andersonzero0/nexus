import { useEffect, useRef, useState } from "react";
import { useSearch } from "@tanstack/react-router";

export const THUMBNAIL_REFRESH_MS = 30_000;

/**
 * A small static screenshot on a running machine block, refreshed at most every 30 s. It exists only while the block is on screen (the
 * canvas does not render blocks outside the viewport) and while this machine's panel is CLOSED — an open panel holds the live stream
 * instead, so there is never more than one stream or poll for a machine.
 */
export function MachineThumbnail({ environmentId, name }: { environmentId: string; name: string }) {
  const open = useSearch({ from: "/map", select: (s) => s.open, shouldThrow: false });
  const panelOpen = open === `env:${environmentId}`;
  const [url, setUrl] = useState<string | null>(null);
  const current = useRef<string | null>(null);
  useEffect(() => {
    if (panelOpen) return;
    let stopped = false;
    const poll = async (): Promise<void> => {
      try {
        const res = await fetch(`/api/environments/${environmentId}/screenshot`, { credentials: "same-origin", cache: "no-store" });
        if (!res.ok) return;
        const next = URL.createObjectURL(await res.blob());
        if (stopped) {
          URL.revokeObjectURL(next);
          return;
        }
        if (current.current) URL.revokeObjectURL(current.current);
        current.current = next;
        setUrl(next);
      } catch {
        /* no thumbnail is fine: the block is complete without one */
      }
    };
    void poll();
    const timer = setInterval(() => {
      void poll();
    }, THUMBNAIL_REFRESH_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [environmentId, panelOpen]);
  useEffect(
    () => () => {
      if (current.current) URL.revokeObjectURL(current.current);
    },
    [],
  );
  // the box is always there while the machine runs, so the block never changes size when a screenshot arrives (ports stay where they were)
  return (
    <div className="nx-thumb" data-testid="machine-thumbnail-box">
      {url && !panelOpen ? <img src={url} alt={`Latest screenshot of ${name}`} data-testid="machine-thumbnail" /> : null}
    </div>
  );
}

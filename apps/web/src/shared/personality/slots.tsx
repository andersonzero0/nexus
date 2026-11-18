import { createElement, useEffect, useState } from "react";
import { SPRITES, type SpriteSlot } from "./catalog";
import { loadPiixpal } from "./piixpal/loader";
import { usePersonality } from "./provider";

/** A contained, decorative sprite: `aria-hidden`, no pointer events, `still` under reduced motion. Renders nothing until (and unless) the chunk loads. */
function Sprite({ slot, label }: { slot: SpriteSlot; label: string }) {
  const { effective, reducedMotion } = usePersonality();
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  useEffect(() => {
    if (!effective) return;
    let alive = true;
    void loadPiixpal().then((ok) => {
      if (alive) setState(ok ? "ready" : "failed");
    });
    return () => {
      alive = false;
    };
  }, [effective]);
  if (!effective || state === "failed") return null;
  const s = SPRITES[slot];
  // the box is reserved while the chunk loads, so the page does not jump when the character appears
  return (
    <span className="nx-personality" data-personality={label} data-loaded={state === "ready"} aria-hidden="true" style={{ pointerEvents: "none", display: "inline-flex", width: s.size, height: s.size, flex: "none" }}>
      {state === "ready" ? createElement("piix-sprite", { name: s.name, size: String(s.size), ...(reducedMotion ? { still: "" } : {}), look: "none" }) : null}
    </span>
  );
}

/** Empty states of list pages and the empty canvas. The text stays OUTSIDE the slot, so nothing is lost when personality is off. */
export function EmptyCompanion({ variant }: { variant: string }) {
  return <Sprite slot="empty" label={`empty:${variant}`} />;
}

/** Art of the first-run guide on the empty canvas (never over its buttons). */
export function FirstRunGuideArt() {
  return <Sprite slot="firstRun" label="first-run" />;
}

/** A small sprite for a wait longer than 600 ms, shown after a form was submitted and outside its fields. */
export function WaitCompanion({ delayMs = 600 }: { delayMs?: number }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      setLate(true);
    }, delayMs);
    return () => {
      clearTimeout(t);
    };
  }, [delayMs]);
  return late ? <Sprite slot="wait" label="wait" /> : null;
}

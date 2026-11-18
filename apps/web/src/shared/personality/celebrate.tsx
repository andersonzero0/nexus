import { createRoot } from "react-dom/client";
import { CELEBRATIONS, type CelebrationKind } from "./catalog";
import { readPersonality } from "./schema";

export const CELEBRATION_MS = 2200;

/**
 * A sticker pops near the bottom-right of the screen (outside operational content) and goes away by itself in under 2.5 s. It is
 * decorative: `aria-hidden`, `pointer-events: none`, and no `peel` motion under reduced motion. Skipped when personality is off, in
 * forced-colours mode, or if the sticker chunk fails to load. Never throws.
 */
export function celebrate(kind: CelebrationKind): void {
  try {
    if (typeof window === "undefined" || !readPersonality().enabled) return;
    if (window.matchMedia("(forced-colors: active)").matches) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    void import("./stickers").then((mod) => {
      const Sticker = mod[CELEBRATIONS[kind]];
      const host = document.createElement("div");
      host.setAttribute("aria-hidden", "true");
      host.setAttribute("data-personality", `celebrate:${kind}`);
      host.style.cssText = "position:fixed;right:24px;bottom:24px;z-index:var(--nx-z-toast, 60);pointer-events:none;";
      document.body.appendChild(host);
      const root = createRoot(host);
      root.render(<Sticker size={88} aria-hidden="true" {...(reduced ? {} : { peel: true })} />);
      setTimeout(() => {
        root.unmount();
        host.remove();
      }, CELEBRATION_MS);
    }, () => undefined);
  } catch {
    /* a celebration is never worth an error */
  }
}

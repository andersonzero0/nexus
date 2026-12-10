import { createElement, useEffect, useState } from "react";
import { loadPiixpal } from "./piixpal/loader";
import { usePersonality } from "./provider";

const MASCOTS = ["nori", "pip", "kuro", "mochi"] as const;
export type MascotName = (typeof MASCOTS)[number];
export type AgentMascotState = "idle" | "working" | "needs_you" | "asleep";
const SIZE = 40;

/** Every agent keeps one character: a stable hash of its id picks it. */
export function mascotFor(agentId: string): MascotName {
  let h = 0;
  for (const ch of agentId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return MASCOTS[h % MASCOTS.length] ?? "nori";
}

/** The agent's face in a chat header: decorative, off with personality, still when it rests or when motion is reduced. */
export function AgentMascot({ agentId, state }: { agentId: string; state: AgentMascotState }) {
  const { effective, reducedMotion } = usePersonality();
  const [ready, setReady] = useState<"loading" | "ready" | "failed">("loading");
  useEffect(() => {
    if (!effective) return;
    let alive = true;
    void loadPiixpal().then((ok) => { if (alive) setReady(ok ? "ready" : "failed"); });
    return () => { alive = false; };
  }, [effective]);
  if (!effective || ready === "failed") return null;
  const moving = (state === "working" || state === "needs_you") && !reducedMotion;
  return (
    <span className="nx-personality" data-personality={`agent:${state}`} aria-hidden="true" style={{ pointerEvents: "none", display: "inline-flex", width: SIZE, height: SIZE, flex: "none" }}>
      {ready === "ready" ? createElement("piix-sprite", { name: mascotFor(agentId), size: String(SIZE), ...(moving ? {} : { still: "" }), look: "none" }) : null}
    </span>
  );
}

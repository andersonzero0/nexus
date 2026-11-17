import { STREAM_QUALITY_SETTINGS, type StreamQuality } from "@nexus/contracts";

const MAX_SETTINGS_BYTES = 64 * 1024;
const PREFIX = "SETTINGS,";

/**
 * The stock Selkies client sends its encoder preferences as a `SETTINGS,{json}` text frame on connect. The monitoring
 * quality the user chose (FR-050) overrides the framerate and CRF in that frame; everything else is left as the client
 * sent it. Returns undefined for frames that are not a well-formed SETTINGS object (those are forwarded unchanged).
 */
export function applyStreamQuality(frame: string, quality: StreamQuality): string | undefined {
  if (!frame.startsWith(PREFIX) || frame.length > MAX_SETTINGS_BYTES) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(frame.slice(PREFIX.length));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const settings = STREAM_QUALITY_SETTINGS[quality];
  const next: Record<string, unknown> = { ...(parsed as Record<string, unknown>), framerate: settings.framerate, video_crf: settings.video_crf };
  // `picked` lists the keys the client explicitly chose; the quality keys must count as chosen or the server may ignore them.
  const picked = Array.isArray(next["picked"]) ? (next["picked"] as unknown[]).filter((k): k is string => typeof k === "string") : undefined;
  if (picked) next["picked"] = [...new Set([...picked, "framerate", "video_crf"])];
  return `${PREFIX}${JSON.stringify(next)}`;
}

import { z } from "zod";
import { ResourceTypeSchema } from "../catalog/capabilities.js";

export const ResolutionSchema = z.object({ width: z.number().int().min(640).max(7680), height: z.number().int().min(480).max(4320) });
export type Resolution = z.infer<typeof ResolutionSchema>;

const NumRange = z.object({ min: z.number().positive(), max: z.number().positive(), default: z.number().positive() });

/** Template manifest (contracts/environment-runtime.md §C), stored in `environment_templates.manifest`. */
export const TemplateManifestSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  image: z.object({ ref: z.string().min(1), digest: z.string().regex(/^(sha256:[0-9a-f]{64})?$/), base: z.string().min(1) }),
  params: z.object({
    cpuCores: NumRange,
    memoryMb: NumRange.extend({ min: z.number().int().positive(), max: z.number().int().positive(), default: z.number().int().positive() }),
    resolution: z.object({ allowed: z.array(ResolutionSchema).min(1), default: ResolutionSchema }),
  }),
  exposes: z.array(
    z.object({
      type: ResourceTypeSchema,
      name: z.string().min(1).max(40),
      exclusive: z.boolean(),
      capabilities: z.array(z.string()),
      milestone: z.enum(["M1", "M2"]),
    }),
  ),
});
export type TemplateManifest = z.infer<typeof TemplateManifestSchema>;

/** First template: `linux-desktop` 1.0.0. `image.digest` is filled in by `pnpm images:build desktop-linux` (T139). */
export const LINUX_DESKTOP_MANIFEST: TemplateManifest = {
  key: "linux-desktop",
  version: "1.0.0",
  image: {
    ref: "nexus-desktop-linux:1.0.0",
    digest: "",
    base: "ghcr.io/linuxserver/baseimage-selkies:debiantrixie@sha256:8ec2ec5f81bc444643838fe3eea79f0e2ba09f6afff4b6f5b39f3e7cc05efcd1",
  },
  params: {
    cpuCores: { min: 1, max: 8, default: 2 },
    memoryMb: { min: 2048, max: 16384, default: 4096 },
    resolution: { allowed: [{ width: 1280, height: 720 }, { width: 1366, height: 768 }, { width: 1920, height: 1080 }], default: { width: 1280, height: 720 } },
  },
  exposes: [
    { type: "desktop", name: "Desktop", exclusive: true, capabilities: ["desktop.view", "desktop.input"], milestone: "M1" },
    { type: "browser", name: "Browser", exclusive: true, capabilities: ["browser.navigate", "browser.read", "browser.interact", "browser.download"], milestone: "M1" },
    { type: "terminal", name: "Terminal", exclusive: false, capabilities: ["terminal.exec"], milestone: "M2" },
    { type: "filesystem", name: "Files", exclusive: false, capabilities: ["fs.read", "fs.write", "fs.delete"], milestone: "M2" },
  ],
};

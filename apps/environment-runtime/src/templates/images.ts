import { spawn } from "node:child_process";
import { join } from "node:path";
import type { RuntimeImageStatus } from "@nexus/contracts";
import type { DockerGateway } from "../docker/gateway.js";
import { RuntimeError } from "../errors.js";
import type { EventHub } from "../events/events.js";
import type { TemplateDef, TemplateRegistry } from "./registry.js";

/** Builds a template image, reporting progress lines. Rejects with the reason on failure. */
export type ImageBuilder = (def: TemplateDef, onProgress: (line: string) => void) => Promise<void>;

/** Default builder: runs the template's build script (it prints progress to stdout/stderr and exits non-zero on failure). */
export function scriptImageBuilder(repoRoot: string): ImageBuilder {
  return (def, onProgress) =>
    new Promise<void>((resolve, reject) => {
      if (!def.buildScript) {
        reject(new Error(`template ${def.key} has no build script`));
        return;
      }
      const child = spawn("bash", [join(repoRoot, def.buildScript)], { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] });
      const tail: string[] = [];
      const onData = (chunk: Buffer): void => {
        for (const line of chunk.toString("utf8").split("\n")) {
          if (!line.trim()) continue;
          tail.push(line);
          if (tail.length > 20) tail.shift();
          onProgress(line);
        }
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`image build exited with code ${String(code)}: ${tail.slice(-3).join(" | ")}`));
      });
    });
}

/** Tracks image state per template: `ready` comes from Docker, `building`/`failed` from this process. */
export class ImageManager {
  private readonly building = new Set<string>();
  private readonly failures = new Map<string, string>();

  constructor(
    private readonly registry: TemplateRegistry,
    private readonly docker: DockerGateway,
    private readonly builder: ImageBuilder,
    private readonly hub: EventHub,
  ) {}

  private def(key: string): TemplateDef {
    const d = this.registry.get(key);
    if (!d) throw new RuntimeError(404, "NOT_FOUND", `unknown template ${key}`);
    return d;
  }

  async status(key: string): Promise<RuntimeImageStatus> {
    const d = this.def(key);
    if (this.building.has(key)) return { status: "building" };
    const id = await this.docker.imageId(d.imageRef);
    if (id) return { status: "ready", digest: id };
    const error = this.failures.get(key);
    return error ? { status: "failed", error } : { status: "missing" };
  }

  /** Starts a build in the background (202). A second call while building is a no-op. */
  prepare(key: string): void {
    const d = this.def(key);
    if (this.building.has(key)) return;
    this.building.add(key);
    this.failures.delete(key);
    const emit = (detail: Record<string, unknown>): void => {
      this.hub.emit({ environmentId: null, kind: "image_progress", detail: { templateKey: key, ...detail } });
    };
    emit({ status: "building" });
    this.builder(d, (line) => { emit({ status: "building", line }); })
      .then(async () => {
        const id = await this.docker.imageId(d.imageRef);
        if (!id) throw new Error(`build finished but image ${d.imageRef} does not exist`);
        this.building.delete(key);
        emit({ status: "ready", digest: id });
      })
      .catch((e: unknown) => {
        this.building.delete(key);
        const error = e instanceof Error ? e.message : "image build failed";
        this.failures.set(key, error);
        emit({ status: "failed", error });
      });
  }
}

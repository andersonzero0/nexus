import { LINUX_DESKTOP_MANIFEST, type TemplateManifest } from "@nexus/contracts";

/** What the runtime knows about a template: the image it runs and how to build it. */
export interface TemplateDef {
  readonly key: string;
  readonly imageRef: string;
  readonly manifest: TemplateManifest;
  /** Script (relative to the repository root) that builds the image and prints progress lines, e.g. `images/desktop-linux/build.sh`. */
  readonly buildScript?: string;
}

export class TemplateRegistry {
  private readonly byKey = new Map<string, TemplateDef>();
  constructor(defs: readonly TemplateDef[]) {
    for (const d of defs) this.byKey.set(d.key, d);
  }
  get(key: string): TemplateDef | undefined {
    return this.byKey.get(key);
  }
  keys(): string[] {
    return [...this.byKey.keys()];
  }
}

export function defaultTemplates(): TemplateRegistry {
  return new TemplateRegistry([{ key: LINUX_DESKTOP_MANIFEST.key, imageRef: LINUX_DESKTOP_MANIFEST.image.ref, manifest: LINUX_DESKTOP_MANIFEST, buildScript: "images/desktop-linux/build.sh" }]);
}

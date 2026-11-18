import { emptyArrangement, parseArrangement, serializeArrangement, type Annotation, type Arrangement, type BlockKey } from "./arrangement-schema";

/**
 * Browser-local arrangement store (contracts/workspace-storage.md). Framework-free so it is unit-testable; React binds to it with
 * `useSyncExternalStore` (`useArrangement`). Holds geometry and the user's annotations only — never server data.
 */
export const WORKSPACE_KEY = "nexus.workspace.v1";
export const WRITE_DEBOUNCE_MS = 300;
export const NOT_REMEMBERED_NOTICE = "Layout won't be remembered in this browser";
/** A block entry is pruned only after its entity was absent in this many consecutive successful fetches. */
export const PRUNE_AFTER_MISSES = 2;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ArrangementStoreOptions {
  readonly storage?: () => StorageLike | null;
  readonly now?: () => Date;
  readonly debounceMs?: number;
  readonly onNotice?: (message: string) => void;
  readonly warn?: (message: string, issues: readonly string[]) => void;
}

const browserStorage = (): StorageLike | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

export class ArrangementStore {
  private state: Arrangement;
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private dirty = false;
  private busy = false;
  private noticed = false;
  private readonly misses = new Map<string, number>();
  /** True when a valid arrangement was read from storage; false ⇒ the first open runs the automatic layout. */
  hasStored = false;

  constructor(private readonly opts: ArrangementStoreOptions = {}) {
    this.state = this.read();
  }

  private storage(): StorageLike | null {
    return (this.opts.storage ?? browserStorage)();
  }
  private now(): Date {
    return (this.opts.now ?? (() => new Date()))();
  }

  private read(): Arrangement {
    let raw: string | null = null;
    try {
      raw = this.storage()?.getItem(WORKSPACE_KEY) ?? null;
    } catch {
      raw = null;
    }
    if (raw === null) return emptyArrangement(this.now());
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      (this.opts.warn ?? console.warn)("workspace arrangement discarded", ["not valid JSON"]);
      return emptyArrangement(this.now());
    }
    const parsed = parseArrangement(json);
    if (!parsed.ok) {
      (this.opts.warn ?? console.warn)("workspace arrangement discarded", parsed.issues);
      return emptyArrangement(this.now());
    }
    this.hasStored = true;
    return parsed.value;
  }

  // ---- reading --------------------------------------------------------------------------------------------------
  readonly getSnapshot = (): Arrangement => this.state;
  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  // ---- writing --------------------------------------------------------------------------------------------------
  private update(next: Omit<Arrangement, "updatedAt">): void {
    this.state = { ...next, updatedAt: this.now().toISOString() };
    this.dirty = true;
    for (const l of [...this.listeners]) l();
    this.schedule();
  }
  private schedule(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.flush();
    }, this.opts.debounceMs ?? WRITE_DEBOUNCE_MS);
  }

  /** Writes now (also called synchronously on `pagehide`). Failure keeps the state in memory and tells the person once. */
  flush(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.dirty) return;
    this.dirty = false;
    try {
      const s = this.storage();
      if (!s) throw new Error("no storage");
      s.setItem(WORKSPACE_KEY, serializeArrangement(this.state));
      this.hasStored = true;
    } catch {
      if (!this.noticed) {
        this.noticed = true;
        this.opts.onNotice?.(NOT_REMEMBERED_NOTICE);
      }
    }
  }

  setViewport(viewport: Arrangement["viewport"]): void {
    this.update({ ...this.state, viewport });
  }
  setBlockPosition(key: BlockKey, pos: { x: number; y: number }): void {
    this.update({ ...this.state, blocks: { ...this.state.blocks, [key]: pos } });
  }
  /** Replaces many positions at once (first layout, tidy up, free-slot placement of new items). */
  setBlockPositions(positions: Readonly<Record<string, { x: number; y: number }>>): void {
    this.update({ ...this.state, blocks: { ...this.state.blocks, ...(positions as Arrangement["blocks"]) } });
  }
  setPanelWidth(panelWidth: number): void {
    this.update({ ...this.state, panelWidth });
  }
  setAnnotations(annotations: readonly Annotation[]): void {
    this.update({ ...this.state, annotations: [...annotations] });
  }
  setAnnotationsHidden(annotationsHidden: boolean): void {
    this.update({ ...this.state, annotationsHidden });
  }

  // ---- drag/edit in progress and other tabs -----------------------------------------------------------------------
  /** While a drag or an inline edit is in progress, changes from other tabs are ignored. */
  setBusy(busy: boolean): void {
    this.busy = busy;
  }

  /** `storage` event of another tab: applied only when newer and nothing is being dragged or edited here. */
  applyExternal(raw: string | null): boolean {
    if (this.busy || raw === null) return false;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return false;
    }
    const parsed = parseArrangement(json);
    if (!parsed.ok || parsed.value.updatedAt <= this.state.updatedAt) return false;
    this.state = parsed.value;
    this.hasStored = true;
    this.dirty = false;
    for (const l of [...this.listeners]) l();
    return true;
  }

  // ---- reconcile with server data ----------------------------------------------------------------------------------
  /**
   * Prunes stored positions of entities that no longer exist — but only after they were absent from two consecutive SUCCESSFUL fetches,
   * so a transient error never loses a layout. Annotations are never pruned. Returns the keys removed.
   */
  reconcile(presentKeys: ReadonlySet<string>, fetchSucceeded: boolean): BlockKey[] {
    if (!fetchSucceeded) return [];
    const removed: BlockKey[] = [];
    const blocks = { ...this.state.blocks };
    for (const key of Object.keys(blocks)) {
      if (presentKeys.has(key)) {
        this.misses.delete(key);
        continue;
      }
      const n = (this.misses.get(key) ?? 0) + 1;
      if (n >= PRUNE_AFTER_MISSES) {
        Reflect.deleteProperty(blocks, key);
        this.misses.delete(key);
        removed.push(key);
      } else this.misses.set(key, n);
    }
    if (removed.length > 0) this.update({ ...this.state, blocks: blocks });
    return removed;
  }

  /** Browser wiring: flush on `pagehide`, follow `storage` events from other tabs. Returns the detach function. */
  attach(target: Window = window): () => void {
    const onHide = (): void => {
      this.flush();
    };
    const onStorage = (ev: StorageEvent): void => {
      if (ev.key === WORKSPACE_KEY) this.applyExternal(ev.newValue);
    };
    target.addEventListener("pagehide", onHide);
    target.addEventListener("storage", onStorage);
    return () => {
      target.removeEventListener("pagehide", onHide);
      target.removeEventListener("storage", onStorage);
    };
  }
}

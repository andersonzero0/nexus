import { useSyncExternalStore } from "react";
import type { Arrangement } from "../model/arrangement-schema";
import { ArrangementStore } from "../model/arrangement-store";

/** The one arrangement store of this browser tab (key `nexus.workspace.v1`). Created lazily so tests can run without storage. */
let store: ArrangementStore | undefined;
const noticeListeners = new Set<(message: string) => void>();

export function workspaceStore(): ArrangementStore {
  store ??= new ArrangementStore({
    onNotice: (message) => {
      for (const l of noticeListeners) l(message);
    },
  });
  return store;
}

export const onWorkspaceNotice = (fn: (message: string) => void): (() => void) => {
  noticeListeners.add(fn);
  return () => noticeListeners.delete(fn);
};

/** Test seam. */
export const resetWorkspaceStore = (next?: ArrangementStore): void => {
  store = next;
};

export function useArrangement(): Arrangement {
  const s = workspaceStore();
  return useSyncExternalStore(s.subscribe, s.getSnapshot);
}

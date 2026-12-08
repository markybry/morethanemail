import { useSyncExternalStore } from "react";

// Filing by dragging onto the sidebar. The sidebar sits outside the board's
// drag area, so the board finds what's under the pointer from the page
// (data-file-drop), and the sidebar follows this to show where it would land.
export const FILE_AREA = "area"; // the File area; anything else is a label's id
export const DELETE_DROP = "delete"; // the Delete target at the top while dragging
export const IGNORE_DROP = "ignore"; // under it: ignore the sender
export const ARCHIVE_DROP = "archive"; // and archive it: out of the Inbox and off the board

type State = { ready: boolean; dragging: boolean; over: string | null };
let state: State = { ready: false, dragging: false, over: null };
const listeners = new Set<() => void>();

// ready: there is mail to triage on screen. dragging: a piece of it is being dragged.
export function setFileDrop(next: Partial<State>) {
  const merged = { ...state, ...next };
  if (merged.ready === state.ready && merged.dragging === state.dragging && merged.over === state.over) return;
  state = merged;
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useFileReady = () => useSyncExternalStore(subscribe, () => state.ready, () => false);
export const useFileDragging = () => useSyncExternalStore(subscribe, () => state.dragging, () => false);
// Is it being dragged over this target?
export const useFileOver = (target: string | undefined) =>
  useSyncExternalStore(subscribe, () => !!target && state.over === target, () => false);

// What's under the pointer: a target, "" for elsewhere on the sidebar, null for off it.
export function fileTargetAt(x: number, y: number): string | null {
  for (const el of document.elementsFromPoint(x, y)) {
    if (!el.closest("[data-sidebar]")) continue;
    return el.closest<HTMLElement>("[data-file-drop]")?.dataset.fileDrop ?? "";
  }
  return null;
}

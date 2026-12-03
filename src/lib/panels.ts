import { useSyncExternalStore } from "react";
import { setStoredFlag, useStoredFlag } from "./stored";

// The panels around the board: the left sidebar, and on the right triage, tasks
// and summary. Their toggles sit in the top bar.
const TRIAGE = "mte.triageOpen";
const RIGHT = "mte.sideOpen";

export const useLeftOpen = () => useStoredFlag("mte.leftOpen", true);
// Triage, folded or not, at the top of the right panel.
export const useTriageOpen = () => useStoredFlag(TRIAGE, true);
// Open to start with: triage is there.
export const useRightOpen = () => useStoredFlag(RIGHT, true);

// So a link to triage shows its mail even if it was hidden last time.
export const unfoldTriage = () => {
  setStoredFlag(RIGHT, true);
  setStoredFlag(TRIAGE, true);
};

// How much mail there is to triage on the board being looked at; null when
// there's no triage panel to show (an empty one, another view, another page).
let triage: number | null = null;
const listeners = new Set<() => void>();
export function setTriageCount(n: number | null) {
  if (n === triage) return;
  triage = n;
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useTriageCount = () => useSyncExternalStore(subscribe, () => triage, () => null);

import { useSyncExternalStore } from "react";
import { setStoredFlag, useMedia, useStoredFlag } from "./stored";

// The panels around the board: the left sidebar, triage along the bottom, and
// tasks and summary on the right. Their toggles sit in the top bar.
const BOTTOM = "mte.triageOpen";

export const useLeftOpen = () => useStoredFlag("mte.leftOpen", true);
export const useBottomOpen = () => useStoredFlag(BOTTOM, true);
// Starts hidden where it would squeeze the board.
export const useRightOpen = () => useStoredFlag("mte.sideOpen", useMedia("(min-width: 1600px)", true));

// So a link to triage shows its mail even if it was hidden last time.
export const unfoldTriage = () => setStoredFlag(BOTTOM, true);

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

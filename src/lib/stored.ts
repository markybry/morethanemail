import { useCallback, useSyncExternalStore } from "react";

// On/off choices remembered in this browser (folds, the side panel). The server
// and the first paint use the default, so they always match.
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const memory = new Map<string, string>(); // for when localStorage isn't available
const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return memory.get(key) ?? null;
  }
};

export function setStoredFlag(key: string, on: boolean) {
  const v = on ? "1" : "0";
  try {
    localStorage.setItem(key, v);
  } catch {
    memory.set(key, v);
  }
  listeners.forEach((l) => l());
}

export function useStoredFlag(key: string, initial: boolean) {
  const v = useSyncExternalStore(subscribe, () => read(key), () => null);
  const on = v === null ? initial : v === "1";
  return [on, () => setStoredFlag(key, !on)] as const;
}

// A short text choice remembered the same way (which label triage shows).
export function useStoredText(key: string, initial: string) {
  const v = useSyncExternalStore(subscribe, () => read(key), () => null);
  const set = useCallback(
    (next: string) => {
      try {
        localStorage.setItem(key, next);
      } catch {
        memory.set(key, next);
      }
      listeners.forEach((l) => l());
    },
    [key],
  );
  return [v ?? initial, set] as const;
}

// Does the screen match? `server` is the answer before the browser is known.
export function useMedia(query: string, server: boolean) {
  const sub = useCallback(
    (l: () => void) => {
      const m = window.matchMedia(query);
      m.addEventListener("change", l);
      return () => m.removeEventListener("change", l);
    },
    [query],
  );
  return useSyncExternalStore(sub, () => window.matchMedia(query).matches, () => server);
}

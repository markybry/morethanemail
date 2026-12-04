"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { usePathname, useSearchParams } from "next/navigation";

// A thin bar across the top of the window while the app moves to another page
// (a label, Settings, a search), so a click always shows it was taken. It starts
// on a click on any link within the app, or from code that moves by itself
// (startNavigation), and ends when the new page's address is in place.
let pending = false;
const listeners = new Set<() => void>();
const set = (v: boolean) => {
  if (pending === v) return;
  pending = v;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

// For code that navigates with the router (not a link): call it just before.
export function startNavigation() {
  set(true);
}

export function NavProgress() {
  const on = useSyncExternalStore(subscribe, () => pending, () => false);
  const pathname = usePathname();
  const search = useSearchParams();

  // Arrived: the address changed.
  useEffect(() => set(false), [pathname, search]);

  // A click on a link to another page of the app.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as HTMLElement | null)?.closest?.("a");
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin) return;
      if (url.pathname === location.pathname && url.search === location.search) return;
      set(true);
    };
    // After the link's own handler, so one that cancels the move (preventDefault) doesn't start it.
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  // Never stuck: give up after a while (a failed or cancelled move).
  useEffect(() => {
    if (!on) return;
    const t = setTimeout(() => set(false), 20_000);
    return () => clearTimeout(t);
  }, [on]);

  // Shown after a moment, so a page that's there at once doesn't flash it.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!on) return setShown(false);
    const t = setTimeout(() => setShown(true), 120);
    return () => clearTimeout(t);
  }, [on]);

  if (!shown) return null;
  return (
    <div role="progressbar" aria-label="Loading" className="pointer-events-none fixed inset-x-0 top-0 z-[60] h-[3px] overflow-hidden bg-terracotta/15">
      <div className="nav-progress h-full w-1/3 rounded-full bg-terracotta" />
    </div>
  );
}

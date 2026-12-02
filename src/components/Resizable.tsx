"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

// A width the user can drag to change, remembered per browser in localStorage.
export function useStoredWidth(key: string, initial: number, min: number, max: number) {
  const [width, setWidth] = useState(initial);

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(key));
      if (saved) setWidth(clamp(saved, min, max));
    } catch {}
  }, [key, min, max]);

  const save = useCallback(
    (w: number) => {
      try {
        localStorage.setItem(key, String(w));
      } catch {}
    },
    [key],
  );

  return { width, setWidth: (w: number) => setWidth(clamp(w, min, max)), save, reset: () => (setWidth(initial), save(initial)) };
}

// A thin drag handle on the edge of a panel. `edge` is the side it sits on:
// a handle on the left edge grows the panel when dragged left, one on the top
// edge grows it when dragged up (then `width` is the panel's height).
export function ResizeHandle({
  width,
  onResize,
  onDone,
  onReset,
  edge = "right",
  label,
}: {
  width: number;
  onResize: (w: number) => void;
  onDone: (w: number) => void;
  onReset: () => void;
  edge?: "left" | "right" | "top";
  label: string;
}) {
  const drag = useRef<{ startX: number; startWidth: number; last: number } | null>(null);
  const tall = edge === "top";
  const at = (e: React.PointerEvent) => (tall ? e.clientY : e.clientX);

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const delta = at(e) - d.startX;
    d.last = d.startWidth + (edge === "right" ? delta : -delta);
    onResize(d.last);
  };

  const end = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    if (d.last !== d.startWidth) onDone(d.last);
  };

  return (
    <div
      role="separator"
      aria-orientation={tall ? "horizontal" : "vertical"}
      aria-label={label}
      title={`${label} · drag to resize, double-click to reset`}
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation(); // don't start a card drag
        e.currentTarget.setPointerCapture(e.pointerId);
        // No width of its own (0: fitted to the space): start from what it is now.
        const box = e.currentTarget.parentElement;
        // A height can be capped by the screen, so start from what's showing.
        const now = (tall ? box?.offsetHeight : width || box?.offsetWidth) || 0;
        drag.current = { startX: at(e), startWidth: now, last: now };
        document.body.style.userSelect = "none";
        document.body.style.cursor = tall ? "row-resize" : "col-resize";
      }}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={onReset}
      className={`group absolute z-20 max-md:hidden ${
        tall ? "-top-1 left-0 flex h-2 w-full cursor-row-resize items-center" : `top-0 h-full w-2 cursor-col-resize ${edge === "right" ? "-right-1" : "-left-1"}`
      }`}
    >
      <div
        className={`bg-transparent transition-colors group-hover:bg-terracotta group-active:bg-accent-soft0 ${tall ? "h-0.5 w-full" : "mx-auto h-full w-0.5"}`}
      />
    </div>
  );
}

// Pass a stored width to CSS as --w, so a class can use it on larger screens
// only (md:w-[var(--w)]) while phones get a full-width layout.
export const widthVar = (px: number) => ({ "--w": `${px}px` }) as React.CSSProperties;
export const heightVar = (px: number) => ({ "--h": `${px}px` }) as React.CSSProperties;

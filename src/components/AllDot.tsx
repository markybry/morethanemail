"use client";

import { useMemo } from "react";
import { useMail } from "./MailContext";

// All, as a dot: one circle cut into equal slices, one per top-level label in
// its colour (in the order All's rows list them), so it reads as "every label".
export function AllDot({ className = "h-4 w-4" }: { className?: string }) {
  const { labels, colorOfPath } = useMail();
  const background = useMemo(() => {
    const tops = [...new Set(labels.filter((l) => l.id.startsWith("Label_")).map((l) => l.name.split("/")[0]))].sort((a, b) => a.localeCompare(b));
    const colors = tops.map((name) => colorOfPath(name)).filter(Boolean);
    if (!colors.length) return "var(--color-oat)";
    const step = 360 / colors.length;
    return `conic-gradient(${colors.map((c, i) => `${c} ${i * step}deg ${(i + 1) * step}deg`).join(", ")})`;
  }, [labels, colorOfPath]);
  return <span aria-hidden className={`inline-block shrink-0 rounded-full ring-1 ring-black/20 ${className}`} style={{ background }} />;
}

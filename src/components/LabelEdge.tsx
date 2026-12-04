"use client";

import { useMail } from "./MailContext";

// A ticket's most specific label of the user's own ("Clients/Acme" over "Clients").
export function useOwnLabel(labelIds: string[]): string | undefined {
  const { labelNames } = useMail();
  return labelIds
    .filter((id) => id.startsWith("Label_") && labelNames.has(id))
    .sort((a, b) => labelNames.get(b)!.split("/").length - labelNames.get(a)!.split("/").length)[0];
}

// The left edge of every ticket, wherever it's shown, in the colour of its own
// label; quiet when it has none yet. Its box needs `relative overflow-hidden`.
export function LabelEdge({ labelIds, className = "w-1.5" }: { labelIds: string[]; className?: string }) {
  const { labelNames, colorOf } = useMail();
  const own = useOwnLabel(labelIds);
  return (
    <span
      aria-hidden
      title={own ? labelNames.get(own)?.split("/").join(" › ") : "No label yet"}
      className={`absolute inset-y-0 left-0 ${className}`}
      style={{ background: (own && colorOf(own)) || "var(--color-line-strong)" }}
    />
  );
}

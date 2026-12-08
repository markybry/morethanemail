"use client";

import { useEffect, useState } from "react";
import { useMail } from "./MailContext";
import { LabelPicker, type PickedLabel } from "./LabelPicker";
import { LabelDot } from "./LabelDot";

// Filing means giving it a label: only labelled things are kept in Inbox.
// Asked when something with no label is filed. Pick a label, or type a new one
// ("Clients/JR" nests it). Anything not worth a label is ignored or deleted instead.
export function FileUnder({
  count,
  labelOnly = false,
  archiving = false,
  suggest,
  startLevel,
  applied = [],
  onRemove,
  onPick,
  onClose,
}: {
  count: number; // how many are being filed
  labelOnly?: boolean; // just add a label: nothing is filed
  archiving?: boolean; // dropped on Archive: labelled, then archived
  suggest?: string[]; // labels offered first
  startLevel?: string; // browsing starts inside this label
  applied?: string[]; // the labels it already has: shown, each with a ✕
  onRemove?: (labelId: string) => Promise<string | undefined>; // take one off (an error, if any)
  onPick: (label: { id: string } | { name: string }) => Promise<string | undefined>; // an error, if any
  onClose: () => void;
}) {
  const { noteLabelUsed, labelNames, colorOf } = useMail();
  const [removing, setRemoving] = useState<string | null>(null);
  const shownApplied = applied.filter((id) => labelNames.has(id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const pick = async (label: PickedLabel) => {
    if (busy) return;
    setBusy(true);
    setError("");
    const err = await onPick(label);
    setBusy(false);
    if (!err && "id" in label) noteLabelUsed(label.id);
    if (err) setError(err);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-[15vh]">
      <div className="dialog-backdrop animate-fade-in absolute inset-0" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-label={labelOnly ? "Add a label" : archiving ? "Archive, under a label" : "Remove from board, under a label"} className="dialog animate-zoom-in relative w-full max-w-md rounded-3xl p-4">
        <h2 className="text-base font-bold text-walnut">{labelOnly ? "Add a label" : archiving ? "Archive, under…" : "Remove from board, under…"}</h2>
        <p className="mt-0.5 text-xs text-muted">
          {labelOnly
            ? `Pick a label for ${count === 1 ? "this" : `these ${count}`}, or type a new one. ${count === 1 ? "It stays" : "They stay"} where ${count === 1 ? "it is" : "they are"}.`
            : `Only labelled things are filed. Pick a label for ${count === 1 ? "this" : `these ${count}`}, or ignore or delete ${count === 1 ? "it" : "them"} instead.`}
        </p>
        {/* What it has already, so a change is made knowing that. */}
        {shownApplied.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted">On it:</span>
            {shownApplied.map((id) => (
              <span key={id} className="inline-flex items-center gap-1 rounded-full border border-line bg-row py-0.5 pr-0.5 pl-2 text-xs font-semibold text-bark">
                <LabelDot color={colorOf(id)} className="h-2.5 w-2.5" />
                {labelNames.get(id)!.split("/").join(" › ")}
                {onRemove && (
                  <button
                    disabled={!!removing || busy}
                    onClick={async () => {
                      setRemoving(id);
                      setError("");
                      const err = await onRemove(id);
                      setRemoving(null);
                      if (err) setError(err);
                    }}
                    className="btn btn-icon btn-danger rounded-full! px-1 py-0 leading-none"
                    title="Take this label off"
                    aria-label={`Take ${labelNames.get(id)} off`}
                  >
                    {removing === id ? "…" : "✕"}
                  </button>
                )}
              </span>
            ))}
          </div>
        )}
        <div className="mt-3">
          <LabelPicker onPick={(l) => void pick(l)} autoFocus busy={busy} suggest={suggest} startLevel={startLevel} exclude={shownApplied} />
        </div>
        {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
        <div className="mt-3 flex justify-end">
          <button onClick={onClose} className="btn">
            {busy ? (labelOnly ? "Adding…" : archiving ? "Archiving…" : "Removing…") : "Cancel"}
          </button>
        </div>
      </div>
    </div>
  );
}

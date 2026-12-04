"use client";

import { useEffect, useState } from "react";
import { useMail } from "./MailContext";
import { LabelPicker, type PickedLabel } from "./LabelPicker";

// Filing means giving it a label: only labelled things are kept in Inbox.
// Asked when something with no label is filed. Pick a label, or type a new one
// ("Clients/JR" nests it). Anything not worth a label is ignored or deleted instead.
export function FileUnder({
  count,
  labelOnly = false,
  suggest,
  startLevel,
  onPick,
  onClose,
}: {
  count: number; // how many are being filed
  labelOnly?: boolean; // just add a label: nothing is filed
  suggest?: string[]; // labels offered first
  startLevel?: string; // browsing starts inside this label
  onPick: (label: { id: string } | { name: string }) => Promise<string | undefined>; // an error, if any
  onClose: () => void;
}) {
  const { noteLabelUsed } = useMail();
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
      <div className="animate-fade-in absolute inset-0 bg-shadow/40 backdrop-blur-[2px]" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-label={labelOnly ? "Add a label" : "Remove from board, under a label"} className="animate-zoom-in relative w-full max-w-md rounded-3xl border border-line bg-cream p-4 shadow-2xl shadow-shadow/40">
        <h2 className="text-base font-bold text-walnut">{labelOnly ? "Add a label" : "Remove from board, under…"}</h2>
        <p className="mt-0.5 text-xs text-muted">
          {labelOnly
            ? `Pick a label for ${count === 1 ? "this" : `these ${count}`}, or type a new one. ${count === 1 ? "It stays" : "They stay"} where ${count === 1 ? "it is" : "they are"}.`
            : `Only labelled things are filed. Pick a label for ${count === 1 ? "this" : `these ${count}`}, or ignore or delete ${count === 1 ? "it" : "them"} instead.`}
        </p>
        <div className="mt-3">
          <LabelPicker onPick={(l) => void pick(l)} autoFocus busy={busy} suggest={suggest} startLevel={startLevel} />
        </div>
        {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
        <div className="mt-3 flex justify-end">
          <button onClick={onClose} className="btn">
            {busy ? (labelOnly ? "Adding…" : "Removing…") : "Cancel"}
          </button>
        </div>
      </div>
    </div>
  );
}

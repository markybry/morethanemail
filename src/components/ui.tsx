"use client";

import { useEffect, useState } from "react";

// Text that becomes an input on click; saves on Enter or blur.
export function InlineEdit({ value, onSave, className = "" }: { value: string; onSave: (v: string) => unknown; className?: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  if (!editing)
    return (
      <button onClick={() => setEditing(true)} className={`min-w-0 truncate text-left hover:text-terracotta ${className}`} title="Click to rename">
        {value}
      </button>
    );

  const commit = () => {
    setEditing(false);
    const v = draft.trim();
    if (v && v !== value) void onSave(v);
    else setDraft(value);
  };
  return (
    <input
      autoFocus
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") {
          setDraft(value);
          setEditing(false);
        }
      }}
      className={`min-w-0 flex-1 rounded border border-terracotta bg-cream px-1 outline-none ${className}`}
    />
  );
}

// A destructive button that asks for a second click instead of a browser dialog.
export function ConfirmButton({
  label,
  confirmLabel,
  onConfirm,
  small,
  tone = "danger",
}: {
  label: string;
  confirmLabel: string;
  onConfirm: () => unknown;
  small?: boolean;
  tone?: "danger" | "warn"; // warn: sets something aside rather than deleting it
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button
      onClick={() => (armed ? (setArmed(false), void onConfirm()) : setArmed(true))}
      className={`btn btn-${tone} ${small ? "" : "px-2.5 py-1 text-sm"} ${armed ? "border-(--act)! bg-(--act)! text-cream!" : ""}`}
    >
      {armed ? confirmLabel : [...label].length === 1 ? <span className="glyph">{label}</span> : label}
    </button>
  );
}

export function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="animate-rise border-t border-dashed border-line px-5 py-4">
      <div className="mb-2 flex items-center">
        <h3 className="text-sm font-semibold text-terracotta">{title}</h3>
        <div className="ml-auto">{action}</div>
      </div>
      {children}
    </section>
  );
}

"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useStoredFlag } from "@/lib/stored";
import { FoldHeader } from "./PanelToggle";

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

// A ⋮ button that opens a short menu of actions (like a Trello list's).
// An item with `confirm` asks for a second click instead of a browser dialog.
export type MenuItem = {
  label: string;
  run: () => unknown;
  tone?: "danger" | "warn" | "file" | "add";
  confirm?: string;
  disabled?: boolean;
  checked?: boolean; // an on/off setting: shows a tick when on
  hint?: string;
};
// The menu's icons, drawn rather than typed: a theme's font can squash ⋮.
function MenuIcon({ kind }: { kind: "more" | "add" }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden className="block">
      {kind === "more" ? (
        <g fill="currentColor">
          <circle cx="8" cy="3" r="1.6" />
          <circle cx="8" cy="8" r="1.6" />
          <circle cx="8" cy="13" r="1.6" />
        </g>
      ) : (
        <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      )}
    </svg>
  );
}

// `glyph`/`round`: another trigger, such as a round + for adding; `up`: opens above it.
export function KebabMenu({
  label,
  items,
  glyph = "more",
  round = false,
  up = false,
  narrow = false,
}: {
  label: string;
  items: MenuItem[];
  glyph?: "more" | "add";
  round?: boolean;
  up?: boolean;
  narrow?: boolean; // fits inside a list's width (a row's menu)
}) {
  const [open, setOpen] = useState(false);
  const [armed, setArmed] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  useEffect(() => {
    if (!open) setArmed(null);
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className={round ? "btn btn-add h-8 w-8 justify-center rounded-full! p-0" : "btn h-6 w-6 shrink-0 justify-center p-0"}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
      >
        <MenuIcon kind={glyph} />
      </button>
      {open && (
        <div
          role="menu"
          className={`absolute z-30 flex ${narrow ? "w-44" : "w-56"} flex-col gap-0.5 rounded-xl border border-line-strong bg-cream p-1 shadow-lg ${up ? "bottom-full mb-1" : "top-full mt-1"} ${round ? "left-0" : "right-0"}`}
        >
          {items.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              disabled={it.disabled}
              title={it.hint}
              onClick={() => {
                if (it.confirm && armed !== it.label) return setArmed(it.label);
                setOpen(false);
                void it.run();
              }}
              // Plain rows, as in any menu: the colour of a risky one is in its text, and
              // asked to confirm it fills with that colour.
              className={`flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-sm font-semibold transition-colors disabled:cursor-default disabled:opacity-40 ${
                armed === it.label
                  ? "bg-[var(--act,var(--color-terracotta))] text-cream"
                  : `${it.tone ? "text-[var(--act)]" : "text-ink"} hover:bg-oat enabled:active:bg-line`
              }`}
              style={it.tone ? ({ "--act": `var(--color-act-${it.tone})` } as React.CSSProperties) : undefined}
            >
              {it.checked !== undefined && <span className="glyph mr-1 inline-block w-3">{it.checked ? "✓" : ""}</span>}
              {armed === it.label ? it.confirm : it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// A section of the card panel. Every one folds, and stays as it was left (per
// section, in this browser). Folded, its contents aren't loaded at all, so a
// folded email isn't fetched (or marked read). A section inside another (the
// parts of Messages, Files) shows as a lighter sub-section.
const InSection = createContext(false);
// On the card page each top-level section is a box of its own; in a dialog
// they run on as stripes divided by a dashed line.
export const BoxedSections = createContext(false);

export function Section({
  id,
  title,
  count,
  action,
  defaultOpen = true,
  children,
}: {
  id?: string; // what its open state is remembered by: give one when the title changes (it has a count in it)
  title: string;
  count?: number;
  action?: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const nested = useContext(InSection);
  const boxed = useContext(BoxedSections);
  const [open, toggle] = useStoredFlag(`mte.card.${id ?? title}`, defaultOpen);
  const header = (
    <div className="flex items-center gap-2">
      <FoldHeader title={title} open={open} onToggle={toggle} className="min-w-0 flex-1">
        {!!count && <span className="text-xs font-semibold text-muted">{count}</span>}
      </FoldHeader>
      {open && action && <div className="ml-auto">{action}</div>}
    </div>
  );
  if (nested)
    return (
      <div className="mt-3 border-l-2 border-line pl-3 first:mt-1">
        {header}
        {open && <div className="mt-1.5">{children}</div>}
      </div>
    );
  return (
    <section
      className={`animate-rise px-5 ${boxed ? `paper rounded-2xl border border-line ${open ? "py-4" : "py-2.5"}` : `border-t border-dashed border-line ${open ? "py-3.5" : "py-2"}`}`}
    >
      {header}
      {open && (
        <InSection.Provider value={true}>
          <div className="mt-2">{children}</div>
        </InSection.Provider>
      )}
    </section>
  );
}

// One that starts folded until opened, for what's seldom needed.
export function FoldSection({ title, count, initial = false, children }: { title: string; count?: number; initial?: boolean; children: React.ReactNode }) {
  return (
    <Section title={title} count={count} defaultOpen={initial}>
      {children}
    </Section>
  );
}

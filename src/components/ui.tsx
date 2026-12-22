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
          e.preventDefault(); // just the rename, not the card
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
  text,
}: {
  label: string;
  items: MenuItem[];
  glyph?: "more" | "add";
  round?: boolean;
  up?: boolean;
  narrow?: boolean; // fits inside a list's width (a row's menu)
  text?: React.ReactNode; // shown on the button, with ▾, in place of the icon (a picker: the current choice)
}) {
  const [open, setOpen] = useState(false);
  const [armed, setArmed] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    // Handled here: the card page leaves Esc alone when it's been used (or it would close too).
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOpen(false);
    };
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
        className={text ? "btn gap-1.5 text-sm font-semibold" : round ? "btn btn-add h-8 w-8 justify-center rounded-full! p-0" : "btn h-6 w-6 shrink-0 justify-center p-0"}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={text ? undefined : label}
        title={label}
      >
        {text ? (
          <>
            {text}
            <span aria-hidden className="text-xs text-muted">
              ▾
            </span>
          </>
        ) : (
          <MenuIcon kind={glyph} />
        )}
      </button>
      {open && (
        <div
          role="menu"
          className={`absolute z-30 flex ${narrow ? "w-44" : "w-56"} flex-col gap-0.5 rounded-xl border border-line-strong bg-cream p-1 shadow-lg ${up ? "bottom-full mb-1" : "top-full mt-1"} ${round || text ? "left-0" : "right-0"}`}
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
      data-section={id ?? title}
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

// A quiet "+ something" for a part of the card that has nothing in it yet:
// empty parts show as these, not as empty forms.
export function AddButton({ label, onClick, title }: { label: string; onClick: () => void; title?: string }) {
  return (
    <button type="button" onClick={onClick} className="btn btn-add text-sm" title={title}>
      + {label}
    </button>
  );
}

// Text kept on the card, shown as text; a click (or the pencil) edits it, and it
// saves when you leave it. Esc puts it back as it was.
export function EditableText({
  value,
  placeholder,
  onSave,
  startEditing = false,
  onDone,
  rows = 3,
  label,
}: {
  value: string;
  placeholder: string;
  onSave: (v: string) => Promise<unknown>;
  startEditing?: boolean; // opened from an "+ Add" button
  onDone?: () => void; // left, whether or not anything changed
  rows?: number;
  label: string; // what it is, for screen readers and the pencil's tooltip
}) {
  const [editing, setEditing] = useState(startEditing);
  const [draft, setDraft] = useState(value);
  const [state, setState] = useState<"idle" | "saving" | "error">("idle");
  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);
  const finish = async () => {
    if (draft !== value) {
      setState("saving");
      try {
        await onSave(draft);
        setState("idle");
      } catch {
        setState("error");
        return; // stays open with the text, to try again
      }
    }
    setEditing(false);
    onDone?.();
  };
  if (!editing)
    return (
      <div className="group relative">
        <p
          onClick={() => setEditing(true)}
          className="cursor-text rounded-lg py-0.5 pr-8 text-sm break-words whitespace-pre-wrap text-ink hover:bg-row"
        >
          {value || <span className="text-muted">{placeholder}</span>}
        </p>
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="btn btn-icon absolute top-0 right-0 opacity-0 group-hover:opacity-100 focus:opacity-100 max-md:opacity-100"
          aria-label={`Edit ${label}`}
          title={`Edit ${label}`}
        >
          ✎
        </button>
      </div>
    );
  return (
    <div>
      <textarea
        autoFocus
        aria-label={label}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void finish()}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault(); // not back to the board
            setDraft(value);
            setEditing(false);
            onDone?.();
          }
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.blur();
        }}
        rows={rows}
        placeholder={placeholder}
        className="field w-full rounded-xl px-2.5 py-1.5 text-sm"
      />
      <p className="mt-0.5 text-xs text-muted">
        {state === "saving" ? "Saving…" : state === "error" ? <span className="text-bad-ink">Couldn&apos;t save. Click away to try again.</span> : "Saves when you click away · Esc to cancel"}
      </p>
    </div>
  );
}

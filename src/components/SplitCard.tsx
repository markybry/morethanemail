"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { BoardEmail } from "@/lib/types";
import type { SplitPick, SplitTo } from "@/lib/splitCard";
import { isLocalThread, senderName, shortDay } from "@/lib/format";
import type { CardChoice } from "./EmailPanel";

type Kind = keyof SplitPick;
type Item = { id: string; text: string; note?: string };

// Tick what belongs elsewhere, then say where: a new card, or one there already.
export function SplitCardDialog({ email, choices, onSplit, onGroup, onClose }: { email: BoardEmail; choices: CardChoice[]; onSplit: (pick: SplitPick, to: SplitTo) => Promise<string | undefined>; onGroup: () => void; onClose: () => void }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [title, setTitle] = useState("");
  const [existing, setExisting] = useState(false);
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<CardChoice | null>(null);
  const [group, setGroup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const groups: { kind: Kind; name: string; items: Item[] }[] = [
    { kind: "tasks", name: "Tasks", items: email.tasks.map((t) => ({ id: t.id, text: t.title, note: [t.done && "done", t.dueDate && `due ${shortDay(t.dueDate)}`, t.owner].filter(Boolean).join(" · ") })) },
    // The card's own email stays: it is the card.
    {
      kind: "emails",
      name: "Emails",
      items: [
        ...email.threads.filter((t) => !isLocalThread(t.threadId) && t.threadId !== email.threadId).map((t) => ({ id: t.threadId, text: t.subject, note: `${senderName(t.from)} · ${shortDay(t.date)}` })),
        ...email.tickets.map((t) => ({ id: t.threadId, text: t.title })),
      ],
    },
    { kind: "notes", name: "Notes", items: email.notes.map((n) => ({ id: n.id, text: n.body, note: `${shortDay(n.createdAt)}${n.superseded ? " · out of date" : ""}` })) },
    { kind: "decisions", name: "Decisions", items: email.brief.decisions.map((d) => ({ id: d, text: d })) },
    { kind: "watch", name: "Things to watch", items: email.brief.watch.map((d) => ({ id: d, text: d })) },
    { kind: "files", name: "Files", items: email.brief.files.map((f) => ({ id: f.location || f.label, text: f.label || f.location })) },
    { kind: "links", name: "Links", items: email.links.map((l) => ({ id: l.id, text: l.title || l.url })) },
    { kind: "chat", name: "WhatsApp", items: email.messages.map((m) => ({ id: m.id, text: m.text, note: `${m.sender} · ${shortDay(m.sentAt)}` })) },
  ];
  const shown = groups.filter((g) => g.items.length);
  const key = (kind: Kind, id: string) => `${kind}:${id}`;
  const toggle = (keys: string[], on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      for (const k of keys) if (on) next.add(k);
      else next.delete(k);
      return next;
    });
  const q = query.trim().toLowerCase();
  const found = choices.filter((c) => c.threadId !== email.threadId && (!q || c.title.toLowerCase().includes(q))).slice(0, 6);
  const ready = picked.size > 0 && (existing ? !!target : !!title.trim());

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError("");
    const pick: SplitPick = {};
    for (const g of shown) {
      const ids = g.items.filter((i) => picked.has(key(g.kind, i.id))).map((i) => i.id);
      if (ids.length) pick[g.kind] = ids;
    }
    const err = await onSplit(pick, existing ? { cardId: target!.threadId } : { title: title.trim() }).catch(() => "Couldn't reach the server. Try again.");
    if (!err) {
      onClose();
      if (group && !existing) onGroup();
      return;
    }
    setBusy(false);
    setError(err);
  };
  const on = "border-terracotta! bg-accent-soft! text-accent-ink!";

  // On the page itself: inside the card, its scrolling area would hold it.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center p-3 pt-[6vh]">
      <div className="dialog-backdrop animate-fade-in absolute inset-0" onClick={onClose} />
      <form
        role="dialog"
        aria-modal="true"
        aria-label="Split card"
        className="dialog animate-zoom-in relative flex max-h-[86vh] w-full max-w-xl flex-col rounded-3xl p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2 className="text-base font-bold text-walnut">Split card</h2>
        <p className="mt-0.5 text-xs text-muted">Tick what to move. It leaves this card, and the two are related.</p>
        <div className="mt-3 min-h-0 flex-1 space-y-3 overflow-y-auto">
          {shown.length === 0 && <p className="text-sm text-muted">There&apos;s nothing on this card to move.</p>}
          {shown.map((g) => {
            const keys = g.items.map((i) => key(g.kind, i.id));
            const all = keys.every((k) => picked.has(k));
            return (
              <fieldset key={g.kind}>
                <legend className="mb-1 flex w-full items-center text-sm font-semibold text-walnut">
                  {g.name}
                  {keys.length > 1 && (
                    <button type="button" onClick={() => toggle(keys, !all)} className="btn ml-auto">
                      {all ? "None" : "All"}
                    </button>
                  )}
                </legend>
                <ul className="space-y-1">
                  {g.items.map((i) => (
                    <li key={i.id}>
                      <label className="list-row flex cursor-pointer items-start gap-2 px-3 py-1.5 text-sm">
                        <input type="checkbox" checked={picked.has(key(g.kind, i.id))} onChange={(e) => toggle([key(g.kind, i.id)], e.target.checked)} className="mt-1 shrink-0" />
                        <span className="min-w-0 flex-1">
                          <span className="line-clamp-2 break-words text-ink">{i.text}</span>
                          {i.note && <span className="block truncate text-xs text-muted">{i.note}</span>}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
            );
          })}
        </div>
        <div className="mt-3 border-t border-line pt-3">
          <div role="group" aria-label="Move to" className="mb-2 flex gap-1.5">
            <button type="button" onClick={() => setExisting(false)} aria-pressed={!existing} className={`btn ${existing ? "" : on}`}>
              New card
            </button>
            <button type="button" onClick={() => setExisting(true)} aria-pressed={existing} className={`btn ${existing ? on : ""}`}>
              Another card
            </button>
          </div>
          {existing ? (
            <>
              <input value={query} onChange={(e) => (setQuery(e.target.value), setTarget(null))} placeholder="Find a card…" aria-label="Find a card" className="field w-full rounded-xl px-2.5 py-1.5 text-sm" />
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {found.map((c) => (
                  <button key={c.threadId} type="button" onClick={() => setTarget(c)} aria-pressed={target?.threadId === c.threadId} className={`btn max-w-full truncate ${target?.threadId === c.threadId ? on : ""}`}>
                    {c.title}
                  </button>
                ))}
                {found.length === 0 && <p className="text-sm text-muted">No cards match.</p>}
              </div>
            </>
          ) : (
            <>
              <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="Title of the new card" aria-label="Title of the new card" className="field w-full rounded-xl px-2.5 py-1.5 text-sm" />
              <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm text-ink">
                <input type="checkbox" checked={group} onChange={(e) => setGroup(e.target.checked)} className="shrink-0" />
                Then group them under a label
              </label>
            </>
          )}
          {error && <p className="mt-2 text-sm text-bad-ink">{error}</p>}
          <div className="mt-3 flex justify-end gap-1.5">
            <button type="button" onClick={onClose} className="btn">
              Cancel
            </button>
            <button disabled={!ready || busy} className="btn btn-add disabled:opacity-60">
              {busy ? "Moving…" : picked.size ? `Move ${picked.size}` : "Move"}
            </button>
          </div>
        </div>
      </form>
    </div>,
    document.body,
  );
}

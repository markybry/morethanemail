"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { fetchGroupChoices, groupUnderLabel, undoGroup } from "@/app/group";
import type { GroupResult } from "@/lib/groupCards";
import type { BoardEmail } from "@/lib/types";
import { cardLabelIds } from "@/lib/cards";
import { cleanLabelName } from "@/lib/format";
import type { CardChoice } from "./EmailPanel";
import { useMail } from "./MailContext";
import { startNavigation } from "./NavProgress";

type Row = { id: string; title: string; note: string };
const shown = (path: string) => path.split("/").join(" › ");

// Name a label and tick the cards that belong under it, all at once. The cards
// split off this one come first and ticked, then the rest under its label.
export function GroupCardsDialog({ email, choices, here, onCards, onClose }: { email: BoardEmail; choices: CardChoice[]; here: string; onCards: (cards: BoardEmail[]) => void; onClose: () => void }) {
  const { labels, labelNames, reloadLabels, noteLabelUsed, boardChanged } = useMail();
  const router = useRouter();
  // Where the label goes: under the card's own label (the closest, when they nest).
  const parents = useMemo(() => {
    const names = cardLabelIds(email).flatMap((id) => (id.startsWith("Label_") && labelNames.get(id) ? [labelNames.get(id)!] : []));
    const hereName = labelNames.get(here);
    return names.filter((n) => !names.some((x) => x.startsWith(`${n}/`))).sort((a, b) => Number(b === hereName) - Number(a === hereName) || a.localeCompare(b));
  }, [email, labelNames, here]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [first] = useState(parents[0] ?? ""); // the card's labels change once it's grouped: the form doesn't
  const parent = chosen ?? first;
  const [name, setName] = useState("");
  const [related, setRelated] = useState<Awaited<ReturnType<typeof fetchGroupChoices>> | null>(null);
  const [marks, setMarks] = useState<Record<string, boolean>>({}); // ticked or unticked by hand
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<Extract<GroupResult, { label: unknown }> | null>(null);
  useEffect(() => {
    let live = true;
    void fetchGroupChoices(email.threadId).then((r) => live && setRelated(r), () => live && setRelated([]));
    return () => {
      live = false;
    };
  }, [email.threadId]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const under = (ids: string[]) => !!parent && ids.some((id) => labelNames.get(id) === parent || labelNames.get(id)?.startsWith(`${parent}/`));
  const near = related ?? [];
  // Ticked to start with: only open cards already about the same client or subject.
  const ticked = (id: string) => marks[id] ?? (id === email.threadId || near.some((r) => r.id === id && r.open && under(r.labelIds)));
  const mine: Row = { id: email.threadId, title: email.title, note: "This card" };
  const relatedRows: Row[] = near.map((r) => ({ id: r.id, title: r.title, note: [r.number !== null && `#${r.number}`, !r.open && "not on the board", !under(r.labelIds) && parent && "under another label"].filter(Boolean).join(" · ") }));
  const others: Row[] = choices.filter((c) => c.threadId !== email.threadId && !near.some((r) => r.id === c.threadId) && under(c.labelIds)).map((c) => ({ id: c.threadId, title: c.title, note: c.status }));
  const groups = [
    { name: "Cards", rows: [mine] },
    { name: "Related", rows: relatedRows },
    { name: parent ? `Others under ${shown(parent)}` : "", rows: others },
  ].filter((g) => g.rows.length);
  const picked = groups.flatMap((g) => g.rows).filter((r) => ticked(r.id)).map((r) => r.id);
  const path = cleanLabelName(parent ? `${parent}/${name}` : name);
  const exists = labels.some((l) => l.name.toLowerCase() === path.toLowerCase());
  const ready = !!cleanLabelName(name) && picked.length > 0 && related !== null;
  const subs = parent ? labels.filter((l) => l.name.startsWith(`${parent}/`)).map((l) => l.name.slice(parent.length + 1)) : [];

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError("");
    const res = await groupUnderLabel(picked, path).catch(() => ({ error: "Couldn't reach the server. Try again." }));
    setBusy(false);
    if ("error" in res) return setError(res.error);
    onCards(res.cards);
    reloadLabels(res.label);
    noteLabelUsed(res.label.id);
    boardChanged();
    setDone(res);
  };
  const undo = async () => {
    if (!done || busy) return;
    setBusy(true);
    setError("");
    const res = await undoGroup(done.undo).catch(() => ({ error: "Couldn't reach the server. Try again.", cards: undefined, deleted: undefined }));
    setBusy(false);
    if (res.cards) onCards(res.cards);
    if (res.deleted) reloadLabels(undefined, { fresh: true, removed: res.deleted });
    boardChanged();
    if (res.error) return setError(res.error);
    setDone(null);
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center p-3 pt-[6vh]">
      <div className="dialog-backdrop animate-fade-in absolute inset-0" onClick={onClose} />
      <form
        role="dialog"
        aria-modal="true"
        aria-label="Group under a label"
        className="dialog animate-zoom-in relative flex max-h-[86vh] w-full max-w-xl flex-col rounded-3xl p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!done) void submit();
        }}
      >
        <h2 className="text-base font-bold text-walnut">Group under a label</h2>
        {done ? (
          <>
            <p role="status" className="mt-2 text-sm text-ink">
              {done.undo.cards.length === 1 ? "1 card is" : `${done.undo.cards.length} cards are`} now under <span className="font-semibold">{shown(done.label.name)}</span>.
            </p>
            {error && <p className="mt-2 text-sm text-bad-ink">{error}</p>}
            <div className="mt-3 flex flex-wrap justify-end gap-1.5">
              <button type="button" disabled={busy} onClick={() => void undo()} className="btn disabled:opacity-60">
                {busy ? "Undoing…" : "Undo"}
              </button>
              <button type="button" onClick={onClose} className="btn">
                Close
              </button>
              <button
                type="button"
                autoFocus
                disabled={busy}
                onClick={() => {
                  onClose();
                  startNavigation();
                  router.push(`/l/${encodeURIComponent(done.label.id)}`);
                }}
                className="btn btn-add disabled:opacity-60"
              >
                Open the label
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="mt-0.5 text-xs text-muted">For work that has grown into several cards: the label holds them together.</p>
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {parents.length > 1 ? (
                <select value={parent} onChange={(e) => setChosen(e.target.value)} aria-label="Inside the label" className="field max-w-full rounded-xl px-2.5 py-1.5 text-sm">
                  {parents.map((p) => (
                    <option key={p} value={p}>
                      {shown(p)}
                    </option>
                  ))}
                </select>
              ) : (
                parent && <span className="text-sm text-muted">{shown(parent)} ›</span>
              )}
              <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={100} list="group-sub-labels" placeholder="Name for the whole thing" aria-label="Label name" className="field min-w-40 flex-1 rounded-xl px-2.5 py-1.5 text-sm" />
              <datalist id="group-sub-labels">
                {subs.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </div>
            <p className="mt-1.5 text-xs text-muted">
              {exists && cleanLabelName(name) ? "That label is there already: the cards join it. " : ""}
              {parent ? `It takes the place of ${shown(parent)} on them, and they still show on its board.` : ""}
            </p>
            <div className="mt-3 min-h-0 flex-1 space-y-3 overflow-y-auto">
              {groups.map((g) => (
                <fieldset key={g.name}>
                  <legend className="mb-1 text-sm font-semibold text-walnut">{g.name}</legend>
                  <ul className="space-y-1">
                    {g.rows.map((r) => (
                      <li key={r.id}>
                        <label className="list-row flex cursor-pointer items-start gap-2 px-3 py-1.5 text-sm">
                          <input type="checkbox" checked={ticked(r.id)} onChange={(e) => setMarks((m) => ({ ...m, [r.id]: e.target.checked }))} className="mt-1 shrink-0" />
                          <span className="min-w-0 flex-1">
                            <span className="line-clamp-2 break-words text-ink">{r.title}</span>
                            {r.note && <span className="block truncate text-xs text-muted">{r.note}</span>}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </fieldset>
              ))}
              {related === null && <p className="text-sm text-muted">Finding related cards…</p>}
            </div>
            <div className="mt-3 border-t border-line pt-3">
              {error && <p className="mb-2 text-sm text-bad-ink">{error}</p>}
              <div className="flex justify-end gap-1.5">
                <button type="button" onClick={onClose} className="btn">
                  Cancel
                </button>
                <button disabled={!ready || busy} className="btn btn-add disabled:opacity-60">
                  {busy ? "Grouping…" : picked.length ? `Group ${picked.length}` : "Group"}
                </button>
              </div>
            </div>
          </>
        )}
      </form>
    </div>,
    document.body,
  );
}

"use client";

import { useEffect, useState } from "react";
import type { BoardEmail } from "@/lib/types";
import { cardLabelIds, senderAddress } from "@/lib/cards";
import { dayOf, plusDays } from "@/lib/day";
import { isLocalThread, senderName, shortDay } from "@/lib/format";
import { isMine, ME } from "@/lib/owners";
import { fetchWaitingNames } from "@/lib/reads";
import { useMail } from "./MailContext";

export type WaitingChange = { waitingOn: string; waitingUntil: string | null };

let asked: Promise<string[]> | null = null; // names used before, asked for once a visit
const SHOWN = 8;

// Who a card is waiting on, and a day to follow up: asked when it's moved into a
// waiting list, and opened from the top of the card. Chase works from this.
export function WaitingOnDialog({ email, moved, onSave, onClose }: { email: BoardEmail; moved: boolean; onSave: (c: WaitingChange) => Promise<boolean>; onClose: () => void }) {
  const { me, myName, labelNames } = useMail();
  const { brief } = email;
  const [who, setWho] = useState(moved ? "" : brief.waitingOn);
  const [known, setKnown] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const today = dayOf(new Date());
  // A new wait doesn't start with a day that's gone.
  const [until, setUntil] = useState(() => {
    const day = brief.waitingUntil?.slice(0, 10) ?? "";
    return moved && day <= today ? "" : day;
  });

  useEffect(() => {
    let live = true;
    asked ??= fetchWaitingNames().catch(() => {
      asked = null; // try again next time
      return [];
    });
    void asked.then((n) => live && setKnown(n));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Whoever wrote to this card first, then names used before.
  const senders = email.threads.filter((t) => !isLocalThread(t.threadId) && senderAddress(t.from) !== me.toLowerCase()).map((t) => senderName(t.from));
  const typed = who.trim().toLowerCase();
  const seen = new Set<string>();
  const names = [...senders, ...known]
    .filter((n) => n && !isMine(n, myName) && !seen.has(n.toLowerCase()) && !!seen.add(n.toLowerCase()))
    .filter((n) => !typed || typed === brief.waitingOn.trim().toLowerCase() || n.toLowerCase().includes(typed))
    .slice(0, SHOWN);

  const save = async (change: WaitingChange) => {
    if (busy) return;
    setBusy(true);
    setError("");
    const name = change.waitingOn.trim();
    // A new name is offered next time, without asking again.
    if (name && !isMine(name, myName) && !known.includes(name)) asked = Promise.resolve([name, ...known]);
    if (await onSave({ ...change, waitingOn: name })) return onClose();
    setBusy(false);
    setError("Couldn't save that. Check your connection and try again.");
  };
  const label = cardLabelIds(email).map((id) => labelNames.get(id)).find(Boolean);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-[15vh]">
      <div className="dialog-backdrop animate-fade-in absolute inset-0" onClick={onClose} />
      <form
        role="dialog"
        aria-modal="true"
        aria-label="Who are you waiting on?"
        className="dialog animate-zoom-in relative w-full max-w-md rounded-3xl p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (who.trim() || until) void save({ waitingOn: who, waitingUntil: until || null });
        }}
      >
        <h2 className="text-base font-bold text-walnut">Who are you waiting on?</h2>
        <p className="mt-0.5 line-clamp-2 text-xs break-words text-muted">
          {email.title}
          {label && ` · ${label.split("/").join(" › ")}`}
        </p>
        <input
          autoFocus
          value={who}
          onChange={(e) => setWho(e.target.value)}
          maxLength={200}
          placeholder="A person or organisation, or just pick a day"
          aria-label="Waiting on"
          className="field mt-3 w-full rounded-xl px-2.5 py-1.5 text-sm"
        />
        <div className="mt-2 flex flex-wrap gap-1.5">
          {names.map((n) => (
            <button key={n} type="button" onClick={() => setWho(n)} aria-pressed={n === who} className={`btn max-w-full truncate ${n === who ? "border-terracotta! bg-accent-soft! text-accent-ink!" : ""}`}>
              {n}
            </button>
          ))}
          {!moved && (
            <button type="button" onClick={() => setWho(ME)} aria-pressed={who === ME} className={`btn ${who === ME ? "border-terracotta! bg-accent-soft! text-accent-ink!" : ""}`}>
              Me
            </button>
          )}
        </div>
        <div className="mt-3 text-xs font-semibold text-bark">Follow up on</div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {[
            { name: "In 3 days", days: 3 },
            { name: "In a week", days: 7 },
            { name: "In 2 weeks", days: 14 },
          ].map((q) => {
            const day = plusDays(today, q.days);
            return (
              <button key={q.days} type="button" onClick={() => setUntil(until === day ? "" : day)} aria-pressed={until === day} className={`btn ${until === day ? "border-terracotta! bg-accent-soft! text-accent-ink!" : ""}`}>
                {q.name}
              </button>
            );
          })}
          <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} aria-label="Follow up on" className="field rounded-lg px-2 py-0.5 text-sm text-bark" />
        </div>
        <p className="mt-1.5 text-xs text-muted">It comes up in Chase that day{until ? "" : ", or after a week with no day set"}.</p>
        {error && <p className="mt-2 text-xs text-bad-ink">{error}</p>}
        <div className="mt-3 flex justify-end gap-1.5">
          {!moved && (brief.waitingOn || brief.waitingUntil) && (
            <button type="button" disabled={busy} onClick={() => void save({ waitingOn: "", waitingUntil: null })} className="btn mr-auto">
              No longer waiting
            </button>
          )}
          <button type="button" onClick={onClose} className="btn">
            {moved ? "Skip" : "Cancel"}
          </button>
          <button disabled={busy || (!who.trim() && !until)} className="btn btn-add disabled:opacity-60">
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </div>
  );
}

// At the top of an open card, always there: who it's waiting on, or a way to say.
export function WaitingOnButton({ brief, onClick }: { brief: BoardEmail["brief"]; onClick: () => void }) {
  const { waitingOn, waitingSince, waitingUntil, chasedAt } = brief;
  const { myName } = useMail();
  const mine = isMine(waitingOn, myName);
  if (!waitingOn && !waitingUntil)
    return (
      <button onClick={onClick} className="btn btn-add" title="Say who this is waiting on, so it comes up in Chase">
        + Waiting on…
      </button>
    );
  return (
    <button onClick={onClick} className="btn max-w-full" title={`${waitingOn ? `Waiting on ${mine ? "you" : waitingOn}` : "Waiting"}. Click to change`}>
      <span className="truncate">
        ⏳ Waiting{waitingOn && <> on {mine ? "me" : waitingOn}</>}
        {waitingOn && waitingSince && <span className="font-normal"> since {shortDay(waitingSince)}</span>}
        {waitingUntil && <span className="font-normal"> · until {shortDay(waitingUntil)}</span>}
        {!mine && chasedAt && <span className="font-normal"> · chased {shortDay(chasedAt)}</span>}
      </span>
    </button>
  );
}

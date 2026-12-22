"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { LabelEdge } from "./LabelEdge";
import { useDraggable } from "@dnd-kit/core";
import { fetchFiled, fetchLabelEmails } from "@/lib/reads";
import type { BoardEmail, FiledCard } from "@/lib/types";
import { cardLabelIds, gmailLinkOf, hasOwnLabel, latestThread, openInGmail } from "@/lib/cards";
import { senderName, shortDate } from "@/lib/format";
import { useMail } from "./MailContext";
import { NewCardForm } from "./NewCard";
import { Loading } from "./Loading";
import { Chevron } from "./PanelToggle";
import { ThreadView } from "./ThreadView";
import { cached, isFresh, remember } from "@/lib/clientCache";
import { LabelDot } from "./LabelDot";
import { GmailIcon } from "./GmailIcon";

// The lists, kept like the board's (see clientCache).
const FILED_KEY = "filed";
const ALL_FRESH_MS = 3 * 60_000;

// The Archive tab: what's archived under the label, older mail included, plus
// labelled cards with no email. Not what's on the board (Lanes shows that) nor
// what's still in the Inbox to triage. Rows that are just an email, with nothing
// added, are marked so.
export function ListView({
  labelId,
  isInbox,
  labelName,
  emails,
  inLens,
  statusOf,
  mergeEmails,
  onOpen,
  onUnfile,
  onNew,
}: {
  labelId: string;
  isInbox: boolean;
  labelName: string;
  emails: Record<string, BoardEmail>;
  inLens: (e: BoardEmail | undefined) => boolean;
  statusOf: (threadId: string) => string | undefined;
  mergeEmails: (list: BoardEmail[]) => void;
  onOpen: (threadId: string) => void;
  onUnfile: (threadId: string) => void;
  onNew: (title: string) => Promise<BoardEmail>; // a new card kept as information, filed here
}) {
  // Done and filed cards: last time's show straight away, the fresh ones replace them.
  const filedHit = cached<{ done: FiledCard[]; filed: FiledCard[] }>(FILED_KEY);
  const [done, setDone] = useState<FiledCard[] | null>(filedHit?.done ?? null);
  const [filed, setFiled] = useState<FiledCard[] | null>(filedHit?.filed ?? null);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const { changeTick } = useMail();

  useEffect(() => {
    let live = true;
    if (filedHit) mergeEmails([...filedHit.done, ...filedHit.filed].map((f) => f.card).filter((c) => !emails[c.threadId]));
    void fetchFiled().then((res) => {
      if (!live) return;
      if (res.error) setError(res.error);
      else remember(FILED_KEY, { done: res.done, filed: res.filed }, true);
      // Cards already on the board keep their live state; the rest join it so they can be opened.
      mergeEmails([...res.done, ...res.filed].map((f) => f.card).filter((c) => !emails[c.threadId]));
      setDone(res.done);
      setFiled(res.filed);
    });
    return () => {
      live = false;
    };
    // Each time the view opens, and again after something on the board changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changeTick]);

  // A done card's status name (Done, Resolved…), by its finished status.
  const doneStatus = useMemo(() => new Map((done ?? []).map((d) => [d.laneId!, d.status!])), [done]);
  // Labelled cards with no email: the mail list below can't include them.
  // Read from the board's state, so a card filed just now shows straight away.
  const pinned = Object.values(emails).filter((e) => e.local && (e.hidden || e.done) && hasOwnLabel(e) && inLens(e));

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="mb-2 flex items-center">
        <button
          onClick={() => setAdding(true)}
          className="btn-press ml-auto rounded-xl btn-add px-3 py-1 text-sm font-bold"
          title="A new card kept as information: notes, links, reference"
        >
          + New
        </button>
      </div>

      {adding && (
        <NewCardForm
          className="mb-2"
          placeholder="Something to keep: a note, a link, a reference…"
          onCreate={async (t) => {
            const card = await onNew(t);
            if (!card.hidden) setAdding(false); // no label yet: it's asked for, then filed
          }}
          onClose={() => setAdding(false)}
        />
      )}
      {error && <p className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pb-6">
        <div
          className="paper rounded-2xl border border-line"
          title={`Archived ${isInbox ? "under your labels" : `under ${labelName}`}, older mail included: not on the board and not waiting in the Inbox. ✉ marks a plain email with nothing added.`}
        >
          {done && filed && (
            <AllMail
              labelId={isInbox ? "ALL" : labelId}
              hideLabelId={isInbox ? undefined : labelId}
              pinned={pinned}
              doneStatus={doneStatus}
              emails={emails}
              statusOf={statusOf}
              mergeEmails={mergeEmails}
              onOpen={onOpen}
              onUnfile={onUnfile}
            />
          )}
          {(!done || !filed) && <Loading />}
        </div>
      </div>
    </div>
  );
}

// Everything under the label from the mail itself, newest first, with search.
function AllMail({
  labelId,
  hideLabelId,
  pinned,
  doneStatus,
  emails,
  statusOf,
  mergeEmails,
  onOpen,
  onUnfile,
}: {
  labelId: string;
  hideLabelId?: string;
  pinned: BoardEmail[]; // filed by hand and not in the mail list: shown first
  doneStatus: Map<string, string>; // finished status names, by status id
  emails: Record<string, BoardEmail>;
  statusOf: (threadId: string) => string | undefined;
  mergeEmails: (list: BoardEmail[]) => void;
  onOpen: (threadId: string) => void;
  onUnfile: (threadId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<BoardEmail[] | null>(null);
  const [next, setNext] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [searched, setSearched] = useState("");
  // Only unread mail (Gmail's is:unread), so the label's unread count can be found.
  const [unread, setUnread] = useState(false);
  const [unreadShown, setUnreadShown] = useState(false);
  const [sort, setSort] = useState<Sort>("newest");
  useEffect(() => {
    try {
      const v = localStorage.getItem(SORT_KEY);
      if (v && v in SORTS) setSort(v as Sort);
    } catch {}
  }, []);
  const changeSort = (v: Sort) => {
    setSort(v);
    try {
      localStorage.setItem(SORT_KEY, v);
    } catch {}
  };

  // The unsearched list is kept like the board's lists: shown straight away
  // next time, and Gmail isn't asked again if it was fetched moments ago.
  // Searches and "Load more" always ask Gmail.
  const allKey = `all:${labelId}`;
  const load = useCallback(
    async (q: string, pageToken?: string, onlyUnread = false) => {
      setBusy(true);
      setError("");
      const res = await fetchLabelEmails(labelId, { query: [onlyUnread ? "is:unread" : "", q].join(" ").trim(), pageToken });
      setBusy(false);
      if (res.error) return setError(res.error);
      setSearched(q);
      setUnreadShown(onlyUnread);
      // Threads added to a card show up as that card, under Done or on the board.
      const own = res.emails.filter((e) => !e.partOf);
      mergeEmails(own);
      setItems((prev) => (pageToken ? [...(prev ?? []), ...own.filter((e) => !prev?.some((p) => p.threadId === e.threadId))] : own));
      setNext(res.nextPageToken);
      if (!q && !pageToken && !onlyUnread) remember(allKey, { items: own, next: res.nextPageToken }, true);
    },
    [labelId, mergeEmails, allKey],
  );

  useEffect(() => {
    const hit = cached<{ items: BoardEmail[]; next?: string }>(allKey);
    if (hit) {
      mergeEmails(hit.items.filter((e) => !emails[e.threadId]));
      setItems(hit.items);
      setNext(hit.next);
      setSearched("");
      if (isFresh(allKey, ALL_FRESH_MS)) return;
    }
    void load("");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per label
  }, [load, allKey]);

  return (
    <div>
      <form
        className="flex gap-2 p-2 pb-0"
        onSubmit={(e) => {
          e.preventDefault();
          void load(query.trim(), undefined, unread);
        }}
      >
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={labelId === "ALL" ? "Search all mail (sender, subject, words)…" : "Search (sender, subject, words)…"}
          className="field min-w-0 flex-1 rounded-xl px-2.5 py-1 text-sm"
        />
        <button disabled={busy} className="btn-press rounded-xl bg-oat px-3 text-sm font-semibold text-bark disabled:opacity-50">
          {busy ? "…" : "Search"}
        </button>
        <button
          type="button"
          aria-pressed={unread}
          onClick={() => {
            setUnread(!unread);
            void load(query.trim(), undefined, !unread);
          }}
          className={`btn-press rounded-xl px-3 text-sm font-semibold ${unread ? "bg-terracotta text-cream" : "bg-oat text-bark"}`}
          title={unread ? "Showing only unread mail: click to show all" : "Show only unread mail (unread in Gmail)"}
        >
          ● Unread
        </button>
        <select
          value={sort}
          onChange={(e) => changeSort(e.target.value as Sort)}
          className="field rounded-xl px-2 text-sm text-bark"
          aria-label="Sort"
          title="Sort what's loaded (Load more fetches older mail)"
        >
          {Object.entries(SORTS).map(([k, v]) => (
            <option key={k} value={k}>
              {v.name}
            </option>
          ))}
        </select>
      </form>
      {error && <p className="p-3 text-sm text-red-600">{error}</p>}
      <List loading={!items && !error} empty={unreadShown ? "Nothing unread here." : searched ? "Nothing found." : "Nothing here yet."}>
        {(() => {
          // Tickets first (anything that became a card: in a list, off the board, or with
          // something added), then the plain emails. The Inbox isn't only for emails.
          // Archived only: not on the board (that's Lanes), and out of the Inbox (still
          // to triage there) or done.
          const archived = (e: BoardEmail) => !statusOf(e.threadId) && (e.hidden || e.done || e.local || !cardLabelIds(e).includes("INBOX"));
          const all = [...pinned.filter((e) => (!searched || matchesText(e, searched)) && (!unreadShown || e.unread)), ...(items ?? []).filter((e) => !pinned.some((p) => p.threadId === e.threadId))]
            .map((item) => emails[item.threadId] ?? item) // live state, so edits in the open card show here
            .filter(archived)
            .sort(SORTS[sort].compare);
          const isTicket = (e: BoardEmail) => !isPlainEmail(e) || !!statusOf(e.threadId) || !!e.hidden;
          const tickets = all.filter(isTicket);
          const plain = all.filter((e) => !isTicket(e));
          const row = (e: BoardEmail, i: number) => (
            <DragRow
              key={e.threadId}
              canDrag={!statusOf(e.threadId) && !e.partOf}
              i={i}
              card={e}
              hideLabelId={hideLabelId}
              tag={statusOf(e.threadId) ?? (e.done ? (e.doneLaneId && doneStatus.get(e.doneLaneId)) || "Done" : e.hidden ? "Off board" : undefined)}
              plain={isPlainEmail(e)}
              when={e.date}
              onOpen={onOpen}
              action={e.hidden ? { label: "Back to Inbox", run: () => onUnfile(e.threadId) } : undefined}
            />
          );
          const heading = (key: string, name: string, n: number) => (
            <li key={key} className="px-1 pt-2 pb-0.5 text-xs font-bold tracking-widest text-muted uppercase first:pt-0">
              {name} · {n}
            </li>
          );
          if (!all.length) return [];
          return [
            ...(tickets.length ? [heading("h-tickets", "Tickets", tickets.length), ...tickets.map(row)] : []),
            ...(plain.length ? [heading("h-emails", "Emails", plain.length), ...plain.map((e, i) => row(e, tickets.length + i))] : []),
          ];
        })()}
      </List>
      {next && (
        <div className="p-2">
          <button
            disabled={busy}
            onClick={() => void load(query.trim(), next, unreadShown)}
            className="btn-press w-full rounded-xl bg-oat p-2 text-sm font-semibold text-bark disabled:opacity-50"
          >
            {busy ? "Loading…" : "Load more"}
          </button>
        </div>
      )}
    </div>
  );
}

// Not in a status (filed, or Done and archived): it can be dragged onto the
// Lanes tab, which opens the lanes under it to drop it into a status.
function DragRow({ canDrag, ...p }: React.ComponentProps<typeof Row> & { canDrag: boolean }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `t:${p.card.threadId}`, disabled: !canDrag });
  return <Row {...p} dragProps={canDrag ? { ref: setNodeRef, ...attributes, ...listeners } : undefined} dragging={isDragging} />;
}

function List({ loading, empty, children }: { loading: boolean; empty: string; children: React.ReactNode[] }) {
  if (loading) return <Loading />;
  if (children.length === 0) return <p className="p-3 text-sm text-muted">{empty}</p>;
  return <ul className="space-y-1.5 p-2">{children}</ul>;
}

// tone: what it does, for its colour (see .btn-danger and the rest in globals.css).
export type RowAction = { label: string; run: () => void; phoneOnly?: boolean; tone?: "danger" | "add" | "file" | "warn" };

export function Row({
  i,
  card,
  hideLabelId,
  tag,
  flag,
  plain,
  when,
  onOpen,
  onGmail,
  action,
  actions = action ? [action] : [],
  dragProps,
  dragging,
}: {
  i: number; // position, for a short stagger as the list comes in
  card: BoardEmail;
  hideLabelId?: string;
  tag?: string;
  flag?: string; // a highlight, such as "Interesting?", that changes nothing else about the row
  plain?: boolean; // just an email, nothing added
  when: string;
  onOpen: (threadId: string) => void;
  onGmail?: (threadId: string) => void; // a double-click (else straight to Gmail)
  action?: RowAction;
  actions?: RowAction[];
  dragProps?: React.ComponentProps<"li">; // a row that can be dragged up to the board
  dragging?: boolean;
}) {
  const { labelNames, colorOf, isRead } = useMail();
  const unread = card.unread && !isRead(card.threadId);
  const here = hideLabelId ? labelNames.get(hideLabelId) : undefined;
  const labels = useMemo(() => {
    const named = cardLabelIds(card)
      .map((id) => ({ id, name: labelNames.get(id) }))
      .filter((l): l is { id: string; name: string } => !!l.name && l.name !== here && !(here && here.startsWith(`${l.name}/`)));
    return named.filter((l) => !named.some((o) => o.name.startsWith(`${l.name}/`))).slice(0, 2);
  }, [card, labelNames, here]);

  const latest = latestThread(card);
  const preview = (card.local ? card.snippet : latest.snippet).trim();
  // Read it here: the whole email opens under the row (fetched only then).
  const readId = "threadId" in latest ? latest.threadId : card.threadId;
  const canRead = !readId.startsWith("local:");
  const [reading, setReading] = useState(false);
  const gmail = gmailLinkOf(card);
  const toGmail = () => (onGmail ? onGmail(card.threadId) : openInGmail(card));
  return (
    <li
      {...dragProps}
      // Laid out by its own width, not the screen's: in the side panel it's narrow even on a desktop.
      className={`list-row group animate-rise @container relative cursor-pointer overflow-hidden py-2 pr-3 pl-4 ${dragProps ? "touch-manipulation select-none" : ""} ${dragging ? "opacity-30" : ""}`}
      style={{ animationDelay: `${Math.min(i, 15) * 25}ms` }}
      // A quick read: a click anywhere on it (its title too) unfolds the email
      // under it, and folds it again. A ticket with no email opens as a card.
      onClick={() => (canRead ? setReading((v) => !v) : onOpen(card.threadId))}
      // Most of the work is done in Gmail: a double-click goes straight there.
      onDoubleClick={gmail ? toGmail : undefined}
      title={canRead ? `Click to ${reading ? "fold" : "read"} it here${gmail ? ", double-click to open in Gmail" : ""}` : undefined}
    >
      <LabelEdge labelIds={cardLabelIds(card)} />
      {/* Wide (the Inbox view): what it is, then the first lines beside it. Narrow (triage): one under the other. */}
      <div className="relative flex flex-col gap-1 @xl:flex-row @xl:items-center @xl:gap-4">
        {/* Left: what it is. */}
        <div className="min-w-0 @xl:w-1/3 @xl:shrink-0">
          <div className="flex items-baseline gap-1.5">
            {plain && (
              <span className="shrink-0 text-xs text-muted" title="Just an email: no tasks, notes or summary on it">
                ✉
              </span>
            )}
            {unread && <span className="h-2 w-2 shrink-0 self-center rounded-full bg-terracotta" title="Unread in Gmail" />}
            <button className={`min-w-0 flex-1 truncate text-left text-sm ${unread ? "font-extrabold" : "font-semibold"} text-walnut group-hover:text-terracotta`}>{card.title}</button>
            <span className="shrink-0 text-xs text-muted">{shortDate(when)}</span>
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-bark">
            <span className="min-w-0 truncate">
              {card.local && card.threads.length <= 1 ? "✎ Ticket" : senderName(latest.from)}
              {card.threads.length > 1 && ` · ✉ ${card.threads.length}`}
            </span>
            {(tag || flag || labels.length > 0) && (
              <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
                {flag && <span className="rounded-full bg-accent-soft px-2 text-[0.6875rem] font-semibold text-accent-ink">{flag}</span>}
                {tag && <span className="rounded-full bg-info-bg px-2 text-[0.6875rem] font-semibold text-info-ink">{tag}</span>}
                {labels.map((l) => (
                  <span key={l.id} className="max-w-40 truncate rounded-full border border-line bg-paper px-2 text-[0.6875rem] font-semibold text-bark" title={l.name.split("/").join(" › ")}>
                    <LabelDot color={colorOf(l.id)} className="mr-1 h-2 w-2 align-middle" />
                    {l.name.split("/").join(" › ")}
                  </span>
                ))}
              </span>
            )}
          </div>
        </div>
        {/* Middle: the first lines of the email (or the card's summary). Clicking them opens the email here. */}
        <div
          className="min-w-0 flex-1 md:pr-16 @xl:border-l @xl:border-line @xl:pl-4"
        >
          {card.summary.trim() && <p className="line-clamp-1 text-xs font-semibold text-ink">{card.summary.trim()}</p>}
          {reading ? (
            // Open below: this line folds it again.
            <p className="text-sm leading-snug text-muted">
              <Chevron open down /> Reading below. Click to fold it.
            </p>
          ) : (
            <p className={`${card.summary.trim() ? "line-clamp-1" : "line-clamp-2"} text-sm leading-snug text-bark`}>{preview || "No preview."}</p>
          )}
        </div>
        {/* What can be done with it: over the end of the row when pointed at, so it takes no room of its own
            (on a phone, under it). Narrow, it sits over the last line and wraps rather than spill out. */}
        <div className="flex max-w-full flex-wrap items-center justify-end gap-1 md:absolute md:right-0 md:bottom-0 md:pl-3 md:group-focus-within:bg-row md:group-hover:bg-row @xl:md:top-0">
          {actions.map((a) => (
            <button
              key={a.label}
              onClick={(e) => {
                e.stopPropagation();
                a.run();
              }}
              className={`btn ${a.tone ? `btn-${a.tone}` : ""} ${a.phoneOnly ? "md:hidden" : ""} md:pointer-events-none md:opacity-0 md:group-focus-within:pointer-events-auto md:group-focus-within:opacity-100 md:group-hover:pointer-events-auto md:group-hover:opacity-100`}
            >
              {a.label}
            </button>
          ))}
          {gmail && (
            <a
              href={gmail}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              title="Open in Gmail (or double-click the row)"
              className="btn"
            >
              <GmailIcon />Gmail
            </a>
          )}
          {canRead && (
            <button
              aria-expanded={reading}
              aria-label={reading ? "Close the email" : "Read the email here"}
              title={reading ? "Close the email" : "Read the whole email here"}
              onClick={(e) => {
                e.stopPropagation();
                setReading((v) => !v);
              }}
              className="btn btn-icon"
            >
              <Chevron open={reading} down />
            </button>
          )}
        </div>
      </div>
      {reading && (
        // Reading and clicking inside the email shouldn't open the side panel, or drag the row.
        <div
          className="mt-2 cursor-auto border-t border-line pt-2 select-text"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
        >
          <ThreadView threadId={readId} />
          <div className="mt-2 flex flex-wrap gap-3">
            {gmail && (
              <a href={gmail} target="_blank" rel="noreferrer" className="btn">
                <GmailIcon />Open in Gmail
              </a>
            )}
            <button onClick={() => onOpen(card.threadId)} className="btn">
              Open card (reply, tasks, labels)
            </button>
            <button onClick={() => setReading(false)} className="btn">
              Close
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

// Just an email: nothing added to it in the app (no tasks, notes, links, summary,
// own title, status or extra threads).
export function isPlainEmail(e: BoardEmail) {
  return (
    !e.local &&
    !e.done &&
    e.threads.length <= 1 &&
    e.tasks.length === 0 &&
    e.notes.length === 0 &&
    e.links.length === 0 &&
    !e.summary.trim() &&
    e.title === e.subject
  );
}

function matchesText(e: BoardEmail, q: string) {
  const needle = q.toLowerCase();
  return [e.title, e.subject, e.from, e.summary, e.snippet].join(" ").toLowerCase().includes(needle);
}

// Sorting the mail: what's loaded, by date, sender or subject.
const SORT_KEY = "mte.listSort";
type Sort = "newest" | "oldest" | "sender" | "subject";
const byText = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });
const SORTS: Record<Sort, { name: string; compare: (a: BoardEmail, b: BoardEmail) => number }> = {
  newest: { name: "Newest first", compare: (a, b) => b.date.localeCompare(a.date) },
  oldest: { name: "Oldest first", compare: (a, b) => a.date.localeCompare(b.date) },
  sender: { name: "Sender A–Z", compare: (a, b) => byText(senderName(latestThread(a).from), senderName(latestThread(b).from)) || b.date.localeCompare(a.date) },
  subject: { name: "Subject A–Z", compare: (a, b) => byText(a.title, b.title) || b.date.localeCompare(a.date) },
};

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { allowSender, backToInbox, createWorkspace, ignoreSenders, trashCard, triageThreads, unignoreSender, untrashCard, untriageThreads } from "@/app/actions";
import { fetchInboxTriage, fetchMoreTriage, fetchRecentlyArchived, fetchSentStarted, labelsBySender } from "@/lib/reads";
import { cached, remember } from "@/lib/clientCache";
import { tracked } from "@/lib/pendingSaves";
import { byCardDate, cardLabelIds, gmailLinkOf, hasOwnLabel, openInGmail, senderAddress } from "@/lib/cards";
import { senderKey } from "@/lib/senders";
import { senderName, timeAgo } from "@/lib/format";
import type { MailSearch } from "@/lib/mail";
import type { BoardEmail, ThreadSnapshot } from "@/lib/types";
import { useMail } from "./MailContext";
import { ThemeIcon, useTheme } from "./ThemeContext";
import { LabelDot } from "./LabelDot";
import { Loading } from "./Loading";
import { ThreadView } from "./ThreadView";

// The Inbox: new mail, dealt with once. Each item (or several from one sender)
// is archived onto labels, or put on the board (To do) under them, or deleted.
// A label is either an archive or work being tracked; only here is that asked.

const CACHE_KEY = "inbox:list";
const DRAG = "application/x-mte-triage";
const TILES = 9;
// Gmail's tabs whose mail stays out unless there's a reason (Updates always comes in).
const OTHER_TABS = ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_FORUMS"];

type Mode = "archive" | "track";
type Undo = { text: string; run: () => Promise<void> };

const snapshot = (e: BoardEmail): ThreadSnapshot => ({ threadId: e.threadId, subject: e.subject, from: e.from, snippet: e.snippet, date: e.date, labelIds: e.labelIds });
const ownLabels = (e: BoardEmail | undefined) => (e ? cardLabelIds(e).filter((id) => id.startsWith("Label_")) : []);

export function InboxView({ ignoredSenders, allowedSenders }: { ignoredSenders: string[]; allowedSenders: string[] }) {
  const { labels, labelNames, colorOf, pinned, recentLabels, noteLabelUsed, boardChanged, reloadLabels, setInboxCount } = useMail();
  const { theme } = useTheme();

  // ----- the mail -----
  const [emails, setEmails] = useState<Record<string, BoardEmail>>({});
  const [order, setOrder] = useState<string[]>([]);
  const [sent, setSent] = useState<Set<string>>(new Set()); // conversations the user started
  const [more, setMore] = useState<MailSearch[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [note, setNote] = useState("");
  const [gone, setGone] = useState<Set<string>>(new Set()); // dealt with here (Undo can bring one back)
  const [ignored, setIgnored] = useState(() => new Set(ignoredSenders));
  const [allowed, setAllowed] = useState(() => new Set(allowedSenders));
  const [bySender, setBySender] = useState<Record<string, string[]>>({});

  const take = useCallback((list: BoardEmail[], sentList: BoardEmail[]) => {
    setEmails((prev) => {
      const next = { ...prev };
      for (const e of [...list, ...sentList]) next[e.threadId] = e;
      return next;
    });
    setOrder((prev) => [...new Set([...prev, ...list.map((e) => e.threadId), ...sentList.map((e) => e.threadId)])]);
    if (sentList.length) setSent((prev) => new Set([...prev, ...sentList.map((e) => e.threadId)]));
  }, []);

  const load = useCallback(async () => {
    const hit = cached<{ list: BoardEmail[]; sent: BoardEmail[] }>(CACHE_KEY);
    if (hit) {
      take(hit.list, hit.sent);
      setLoading(false);
    }
    const [res, s] = await Promise.all([fetchInboxTriage(), fetchSentStarted().catch(() => ({ emails: [] as BoardEmail[] }))]);
    if (res.error) {
      setNote(res.error);
      setLoading(false);
      return;
    }
    setNote("");
    // Fresh from Gmail: what's there now replaces the remembered copy.
    setOrder([]);
    setSent(new Set());
    take(res.emails, s.emails ?? []);
    setMore(res.more ?? []);
    remember(CACHE_KEY, { list: res.emails, sent: s.emails ?? [] }, true);
    setLoading(false);
  }, [take]);
  useEffect(() => void load(), [load]);

  const loadMore = async () => {
    if (loadingMore || !more.length) return;
    setLoadingMore(true);
    const res = await fetchMoreTriage(more).finally(() => setLoadingMore(false));
    if (res.error) return setNote(res.error);
    take(res.emails, []);
    setMore(res.more ?? []);
  };

  // What's still to triage: not on the board, not archived, not on another card,
  // not from an ignored sender, and not Promotions/Social/Forums mail without a
  // reason to see it (starred, labelled, a safe sender).
  const inTray = useCallback(
    (e: BoardEmail) => {
      const ids = cardLabelIds(e);
      return ids.some((id) => OTHER_TABS.includes(id)) && !ids.includes("STARRED") && !hasOwnLabel(e) && !allowed.has(senderAddress(e.from));
    },
    [allowed],
  );
  const queue = useMemo(
    () =>
      order
        .filter((id) => {
          const e = emails[id];
          return !!e && !gone.has(id) && !e.local && !e.hidden && !e.done && !e.partOf && !e.homeId && !ignored.has(senderAddress(e.from)) && !inTray(e);
        })
        .sort((a, b) => byCardDate(emails[a], emails[b])),
    [order, emails, gone, ignored, inTray],
  );
  useEffect(() => {
    if (!loading) setInboxCount(queue.length);
  }, [loading, queue.length, setInboxCount]);
  // The remembered copy follows what's done here, so coming back doesn't show it again.
  useEffect(() => {
    if (!gone.size) return;
    const hit = cached<{ list: BoardEmail[]; sent: BoardEmail[] }>(CACHE_KEY);
    if (hit) remember(CACHE_KEY, { list: hit.list.filter((e) => !gone.has(e.threadId)), sent: hit.sent.filter((e) => !gone.has(e.threadId)) });
  }, [gone]);

  // Where each sender's mail went before: those labels are offered first.
  const asked = useRef(new Set<string>());
  useEffect(() => {
    const froms = queue.map((id) => emails[id]?.from).filter((f): f is string => !!f && !asked.current.has(senderKey(f) ?? ""));
    if (!froms.length) return;
    froms.forEach((f) => asked.current.add(senderKey(f) ?? ""));
    void labelsBySender(froms)
      .then((r) => setBySender((prev) => ({ ...prev, ...r })))
      .catch(() => {});
  }, [queue, emails]);

  // ----- the item in hand -----
  const [cur, setCur] = useState<string | null>(null);
  const lastIndex = useRef(0);
  const currentId = cur && queue.includes(cur) ? cur : (queue[Math.min(lastIndex.current, queue.length - 1)] ?? null);
  const curIndex = currentId ? queue.indexOf(currentId) : -1;
  useEffect(() => {
    if (curIndex >= 0) lastIndex.current = curIndex;
  }, [curIndex]);
  const current = currentId ? emails[currentId] : undefined;

  // Others picked to go with it (the same sender's, or ticked in the list).
  const [extra, setExtra] = useState<Set<string>>(new Set());
  const batch = useMemo(() => queue.filter((id) => extra.has(id) && id !== currentId), [queue, extra, currentId]);
  const sameSender = useMemo(() => {
    if (!current) return [];
    const a = senderAddress(current.from);
    return queue.filter((id) => id !== currentId && senderAddress(emails[id].from) === a);
  }, [current, currentId, queue, emails]);
  const allSameSender = sameSender.length > 0 && sameSender.every((id) => extra.has(id));

  // The labels it will be given: its own to start with, then as picked.
  const [picked, setPicked] = useState<{ id: string | null; labels: string[] }>({ id: null, labels: [] });
  const chosen = picked.id === currentId ? picked.labels : ownLabels(current);
  const toggleLabel = (labelId: string) => setPicked({ id: currentId, labels: chosen.includes(labelId) ? chosen.filter((l) => l !== labelId) : [...chosen, labelId] });

  const choose = (id: string) => {
    setCur(id);
    setExtra(new Set());
    setQ("");
  };

  // ----- the label tiles -----
  const [q, setQ] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const tiles = useMemo(() => {
    const exists = (id: string) => labelNames.has(id);
    const query = q.trim().toLowerCase();
    if (query)
      return labels
        .filter((l) => l.id.startsWith("Label_") && l.name.toLowerCase().includes(query))
        .sort((a, b) => Number(!a.name.toLowerCase().startsWith(query)) - Number(!b.name.toLowerCase().startsWith(query)) || a.name.localeCompare(b.name))
        .slice(0, TILES)
        .map((l) => ({ id: l.id, why: "" }));
    const out: { id: string; why: string }[] = [];
    const add = (ids: string[], why: string) => {
      for (const id of ids) if (exists(id) && !out.some((t) => t.id === id)) out.push({ id, why });
    };
    add(chosen, "");
    add(ownLabels(current), "");
    add(current ? (bySender[senderKey(current.from) ?? ""] ?? []) : [], "suggested");
    add(pinned, "");
    add(recentLabels, "");
    return out.slice(0, Math.max(TILES, chosen.length));
  }, [q, labels, labelNames, chosen, current, bySender, pinned, recentLabels]);
  const exact = labels.some((l) => l.name.toLowerCase() === q.trim().toLowerCase());
  const [making, setMaking] = useState(false);
  const makeLabel = async () => {
    const name = q.trim();
    if (!name || making) return;
    setMaking(true);
    const res = await createWorkspace(name).finally(() => setMaking(false));
    if (res.error || !res.label) return setNote(res.error ?? "Couldn't make that label.");
    reloadLabels(res.label);
    setPicked({ id: currentId, labels: [...chosen, res.label.id] });
    setQ("");
  };

  // ----- archived lately: any can go back to the Inbox -----
  const [archived, setArchived] = useState<BoardEmail[]>([]);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const loadArchived = useCallback(() => void fetchRecentlyArchived().then(setArchived, () => {}), []);
  useEffect(loadArchived, [loadArchived]);
  const sendBack = async (e: BoardEmail) => {
    setArchived((prev) => prev.filter((x) => x.threadId !== e.threadId));
    const res = await tracked(backToInbox([e.threadId])).catch(() => ({ labelIds: {} as Record<string, string[]>, error: "Couldn't do that. Check your connection." }));
    if (res.error) {
      setError(res.error);
      return loadArchived();
    }
    const back = { ...e, hidden: false, homeId: null, labelIds: res.labelIds[e.threadId] ?? e.labelIds };
    setEmails((prev) => ({ ...prev, [e.threadId]: back }));
    setOrder((prev) => (prev.includes(e.threadId) ? prev : [e.threadId, ...prev]));
    restore([e.threadId]);
    choose(e.threadId);
    boardChanged();
  };

  // ----- acting -----
  const [error, setError] = useState("");
  const [overDelete, setOverDelete] = useState(false); // something dragged over Delete
  const [undo, setUndo] = useState<Undo | null>(null);
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), 10_000);
    return () => clearTimeout(t);
  }, [undo]);
  const drop = (ids: string[]) => setGone((prev) => new Set([...prev, ...ids]));
  const restore = (ids: string[]) => setGone((prev) => new Set([...prev].filter((x) => !ids.includes(x))));
  const nameOf = (id: string) => (labelNames.get(id) ?? "").split("/").join(" › ");
  const count = (n: number) => (n === 1 ? "1 email" : `${n} emails`);

  const act = async (mode: Mode, ids: string[], labelIds: string[]) => {
    const list = ids.map((id) => emails[id]).filter((e): e is BoardEmail => !!e);
    if (!list.length) return;
    // The labels each one didn't have yet, so Undo takes off only those.
    const added = [...new Set(labelIds)].filter((l) => list.some((e) => !cardLabelIds(e).includes(l)));
    setError("");
    drop(ids);
    setExtra(new Set());
    const res = await tracked(triageThreads(list.map(snapshot), labelIds, mode)).catch(() => ({ labelIds: {}, error: "Couldn't save that. Check your connection." }));
    if (res.error) {
      restore(ids);
      setError(res.error);
      return;
    }
    setEmails((prev) => {
      const next = { ...prev };
      for (const [t, l] of Object.entries(res.labelIds)) if (next[t]) next[t] = { ...next[t], labelIds: l };
      return next;
    });
    labelIds.forEach(noteLabelUsed);
    boardChanged();
    if (mode === "archive") loadArchived();
    const where = labelIds.length ? labelIds.map(nameOf).join(", ") : "no label";
    setUndo({
      text: `${mode === "archive" ? "Archived" : "On the board"} · ${count(ids.length)} · ${where}`,
      run: async () => {
        const back = await tracked(untriageThreads(ids, added));
        if (back.error) return setError(back.error);
        restore(ids);
        loadArchived();
        setEmails((prev) => {
          const next = { ...prev };
          for (const [t, l] of Object.entries(back.labelIds)) if (next[t]) next[t] = { ...next[t], labelIds: l, hidden: false };
          return next;
        });
        boardChanged();
      },
    });
  };
  const remove = async (ids: string[]) => {
    setError("");
    drop(ids);
    setExtra(new Set());
    const res = await tracked(trashCard(ids)).catch(() => ({ error: "Couldn't delete that. Check your connection." }));
    if (res.error) {
      restore(ids);
      return setError(res.error);
    }
    setUndo({
      text: `Deleted · ${count(ids.length)}`,
      run: async () => {
        const back = await tracked(untrashCard(ids));
        if (back.error) return setError(back.error);
        restore(ids);
      },
    });
  };
  const ignore = async (e: BoardEmail) => {
    const a = senderAddress(e.from);
    setIgnored((prev) => new Set([...prev, a]));
    try {
      await tracked(ignoreSenders([a]));
    } catch {
      setIgnored((prev) => new Set([...prev].filter((x) => x !== a)));
      return setError("Couldn't save that. Check your connection.");
    }
    setUndo({
      text: `Ignoring ${senderName(e.from)}: their mail stays out of the Inbox`,
      run: async () => {
        await tracked(unignoreSender(a));
        setIgnored((prev) => new Set([...prev].filter((x) => x !== a)));
      },
    });
  };
  const alwaysShow = async (e: BoardEmail) => {
    const a = senderAddress(e.from);
    setAllowed((prev) => new Set([...prev, a]));
    await tracked(allowSender(a)).catch(() => setError("Couldn't save that. Check your connection."));
  };

  // What an action works on: the item in hand and those picked with it.
  const targets = currentId ? [currentId, ...batch] : [];
  const archive = (labelIds = chosen) => void act("archive", targets, labelIds);
  const track = (labelIds = chosen) => void act("track", targets, labelIds);
  // Something dragged onto a tile: the item in hand (with its batch), or a row from the list.
  const dropOn = (mode: Mode, labelId: string, dragged: string) => {
    if (dragged === currentId) return void act(mode, targets, [...new Set([...chosen, labelId])]);
    void act(mode, [dragged], [...new Set([...ownLabels(emails[dragged]), labelId])]);
  };

  // ----- keys -----
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.altKey || t.closest("input, textarea, select, [contenteditable=true]")) return;
    const step = (d: number) => {
      const next = queue[Math.max(0, Math.min(queue.length - 1, curIndex + d))];
      if (next) choose(next);
    };
    if (e.key === "ArrowDown" || e.key === "j") step(1);
    else if (e.key === "ArrowUp" || e.key === "k") step(-1);
    else if (e.key === "a" && currentId) archive();
    else if (e.key === "t" && currentId) track();
    else if ((e.key === "Delete" || e.key === "#") && currentId) void remove(targets);
    else if (e.key === "g" && current) openInGmail(current);
    else if (e.key === "u" && undo) {
      void undo.run();
      setUndo(null);
    } else if (e.key === "/") search.current?.focus();
    else if (/^[1-9]$/.test(e.key) && tiles[Number(e.key) - 1]) toggleLabel(tiles[Number(e.key) - 1].id);
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  const [listOpen, setListOpen] = useState(false); // on a phone, the queue folds away

  // ----- the page -----
  if (loading && !queue.length) return <Loading big className="p-8" />;
  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      {/* The queue. */}
      <aside className={`paper flex min-h-0 shrink-0 flex-col border-line md:w-80 md:border-r ${listOpen ? "max-md:max-h-[45vh]" : ""}`}>
        <div className="flex items-center gap-2 px-4 py-3">
          <h1 className="font-display text-lg font-semibold text-walnut">Inbox</h1>
          <span className="rounded-full bg-accent-soft px-2 text-sm font-bold text-accent-ink" title="Left to triage">
            {queue.length}
            {more.length > 0 && "+"}
          </span>
          {loading && <Loading text="Checking" className="ml-auto text-xs" />}
          <button onClick={() => setListOpen((o) => !o)} className="btn ml-auto md:hidden">
            {listOpen ? "Hide list" : "List"}
          </button>
        </div>
        {note && <p className="mx-4 mb-2 rounded-lg bg-warn-bg px-2 py-1 text-xs text-warn-ink">{note}</p>}
        <ul className={`min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3 ${listOpen ? "" : "max-md:hidden"}`}>
          {queue.map((id) => (
            <QueueRow
              key={id}
              email={emails[id]}
              why={whyOf(emails[id], sent.has(id), allowed)}
              current={id === currentId}
              ticked={batch.includes(id)}
              onOpen={() => {
                choose(id);
                setListOpen(false);
              }}
              onTick={() => setExtra((prev) => (prev.has(id) ? new Set([...prev].filter((x) => x !== id)) : new Set([...prev, id])))}
              onDelete={() => void remove([id])}
              canTick={id !== currentId}
            />
          ))}
          {more.length > 0 && (
            <li className="px-1 pt-1">
              <button onClick={loadMore} disabled={loadingMore} className="btn w-full py-1.5">
                {loadingMore ? "Loading…" : "Load more"}
              </button>
            </li>
          )}
        </ul>
        {/* Archived lately: any of it back to the Inbox, after Undo has gone. */}
        {archived.length > 0 && (
          <div className={`border-t border-dashed border-line-strong px-2 pt-2 pb-3 ${listOpen ? "" : "max-md:hidden"}`}>
            <button onClick={() => setArchivedOpen((o) => !o)} className="btn w-full justify-between py-1.5" aria-expanded={archivedOpen}>
              <span>Recently archived</span>
              <span className="text-muted">
                {archived.length} {archivedOpen ? "▴" : "▾"}
              </span>
            </button>
            {archivedOpen && (
              <ul className="mt-1.5 max-h-[40vh] space-y-1 overflow-y-auto">
                {archived.map((e) => (
                  <li key={e.threadId} className="list-row flex items-center gap-2 px-2 py-1.5">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-bark">{senderName(e.from)}</span>
                      <span className="block truncate text-xs text-muted">
                        {e.subject || "(no subject)"}
                        {ownLabels(e).length > 0 && ` · ${ownLabels(e).map(nameOf).join(", ")}`}
                      </span>
                    </span>
                    <button onClick={() => void sendBack(e)} className="btn btn-file shrink-0" title="Back to the Inbox to triage again (keeps its labels)">
                      ↩ Back to Inbox
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </aside>

      {!current ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <ThemeIcon icon={theme.icons.sorted} size={56} className="text-5xl" />
          <p className="font-display text-xl font-semibold text-walnut">{theme.text.sorted}</p>
          <p className="text-sm text-muted">Nothing left to triage. New mail comes in here.</p>
          {undo && <UndoBar undo={undo} onDone={() => setUndo(null)} />}
          {error && <p className="text-sm text-bad-ink">{error}</p>}
        </div>
      ) : (
        <>
          {/* The item in hand. Dragged onto a tile, it goes there. */}
          <section className="flex min-h-0 min-w-0 flex-1 flex-col max-md:min-h-[40vh]">
            <div
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(DRAG, current.threadId);
                e.dataTransfer.effectAllowed = "move";
              }}
              className="card-tactile m-3 mb-0 cursor-grab rounded-2xl p-4 active:cursor-grabbing md:m-4 md:mb-0"
              title="Drag onto a label's Archive or Track"
            >
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="truncate font-semibold text-ink">{senderName(current.from)}</span>
                <span className="truncate text-xs text-muted">{senderAddress(current.from)}</span>
                <span className="ml-auto shrink-0 text-xs text-muted">{timeAgo(current.date)}</span>
              </div>
              <h2 className="mt-1 font-display text-xl leading-snug font-semibold text-walnut">{current.subject || "(no subject)"}</h2>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {whyOf(current, sent.has(current.threadId), allowed) && (
                  <span className="rounded-full bg-info-bg px-2 text-xs font-semibold text-info-ink">{whyOf(current, sent.has(current.threadId), allowed)}</span>
                )}
                {ownLabels(current).map((l) => (
                  <span key={l} className="inline-flex items-center gap-1 rounded-full bg-oat px-2 text-xs text-bark">
                    <LabelDot color={colorOf(l)} />
                    {nameOf(l)}
                  </span>
                ))}
                <span className="ml-auto flex flex-wrap gap-1.5">
                  {gmailLinkOf(current) && (
                    <a href={gmailLinkOf(current)!} target="_blank" rel="noreferrer" className="btn" title="Open in Gmail (G)">
                      Gmail ↗
                    </a>
                  )}
                  {current.labelIds.some((l) => OTHER_TABS.includes(l)) && !allowed.has(senderAddress(current.from)) && (
                    <button onClick={() => void alwaysShow(current)} className="btn btn-add" title="Their mail from Gmail's other tabs always comes into the Inbox">
                      Always show sender
                    </button>
                  )}
                  <button onClick={() => void ignore(current)} className="btn btn-warn" title="Their mail stays out of the Inbox from now on (Settings lists them)">
                    Ignore sender
                  </button>
                  <button onClick={() => void remove(targets)} className="btn btn-danger" title="To Gmail's Trash (Delete key)">
                    🗑 Delete{targets.length > 1 ? ` ${targets.length}` : ""}
                  </button>
                </span>
              </div>
              {sameSender.length > 0 && (
                <button
                  onClick={() => setExtra(allSameSender ? new Set() : new Set(sameSender))}
                  aria-pressed={allSameSender}
                  className="btn mt-3 w-full py-1.5 text-sm"
                >
                  {allSameSender ? `✓ With ${sameSender.length} more from ${senderName(current.from)}` : `+ ${sameSender.length} more from ${senderName(current.from)}: do them together`}
                </button>
              )}
              {batch.length > 0 && !allSameSender && <p className="mt-2 text-xs font-semibold text-accent-ink">With {batch.length} more ticked in the list</p>}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 md:px-4">
              <ThreadView key={current.threadId} threadId={current.threadId} highlight={{ from: current.from, date: current.date, text: current.snippet }} />
            </div>
          </section>

          {/* Where it goes: a label's tile, Archive or Track; or no label; or Delete. */}
          <aside className="paper flex min-h-0 shrink-0 flex-col border-line md:w-[26rem] md:border-l">
            <div className="px-3 pt-3">
              <input
                ref={search}
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setQ("");
                    e.currentTarget.blur();
                  }
                  if (e.key === "Enter") {
                    if (tiles[0] && q.trim()) {
                      toggleLabel(tiles[0].id);
                      setQ("");
                    } else if (q.trim() && !exact) void makeLabel();
                  }
                }}
                placeholder="Find or make a label (/)"
                aria-label="Find or make a label"
                className="field w-full rounded-xl px-3 py-2 text-base"
              />
              {q.trim() && !exact && (
                <button onClick={() => void makeLabel()} disabled={making} className="btn btn-add mt-2 w-full py-1.5 text-sm">
                  + Make label “{q.trim()}”
                </button>
              )}
            </div>
            <div className="grid min-h-0 flex-1 auto-rows-min grid-cols-2 gap-2 overflow-y-auto p-3 md:grid-cols-1 lg:grid-cols-1">
              {tiles.map((t, i) => (
                <LabelTile
                  key={t.id}
                  n={i + 1}
                  name={labelNames.get(t.id) ?? ""}
                  color={colorOf(t.id)}
                  suggested={t.why === "suggested"}
                  picked={chosen.includes(t.id)}
                  onPick={() => toggleLabel(t.id)}
                  onArchive={() => archive([...new Set([...chosen, t.id])])}
                  onTrack={() => track([...new Set([...chosen, t.id])])}
                  onDrop={(mode, dragged) => dropOn(mode, t.id, dragged)}
                />
              ))}
              {tiles.length === 0 && <p className="col-span-full px-1 text-sm text-muted">No labels match.</p>}
            </div>
            <div className="space-y-2 border-t border-line p-3">
              <p className="text-xs text-muted">
                {targets.length > 1 ? `${count(targets.length)}, ` : ""}
                {chosen.length ? `labelled ${chosen.map(nameOf).join(", ")}` : "no label picked"}
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button onClick={() => archive()} className="btn btn-file py-3 text-base" title="Out of the Inbox, kept under its labels (A)">
                  Archive{chosen.length ? "" : ", no label"}
                </button>
                <button onClick={() => track()} className="btn btn-add py-3 text-base" title="On the board, top of the first list (T)">
                  Track{chosen.length ? "" : ", no label"}
                </button>
              </div>
              <button
                onClick={() => void remove(targets)}
                onDragOver={(e) => {
                  if (!e.dataTransfer.types.includes(DRAG)) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  setOverDelete(true);
                }}
                onDragLeave={() => setOverDelete(false)}
                onDrop={(e) => {
                  setOverDelete(false);
                  const id = e.dataTransfer.getData(DRAG);
                  if (!id) return;
                  e.preventDefault();
                  void remove(id === currentId ? targets : [id]);
                }}
                className={`btn btn-danger w-full py-3 text-base ${overDelete ? "scale-105 ring-2 ring-[var(--color-act-danger)]" : ""}`}
                title="To Gmail's Trash (Delete key). Drag an email here too."
              >
                🗑 Delete{targets.length > 1 ? ` ${count(targets.length)}` : ""}
              </button>
              {error && <p className="text-sm text-bad-ink">{error}</p>}
              {undo && <UndoBar undo={undo} onDone={() => setUndo(null)} />}
              <p className="hidden text-[0.6875rem] text-faint md:block">Keys: ↑↓ move · 1–9 pick a label · A archive · T track · Delete · G Gmail · U undo · / find</p>
            </div>
          </aside>
        </>
      )}
    </div>
  );
}

// Why an item is here, when it isn't plain Inbox mail.
function whyOf(e: BoardEmail, startedByMe: boolean, allowed: Set<string>): string | null {
  const ids = cardLabelIds(e);
  if (startedByMe && !ids.includes("INBOX")) return "You started it";
  if (!ids.includes("INBOX")) return "Labelled by a filter";
  if (ids.includes("STARRED")) return "Starred";
  if (hasOwnLabel(e)) return "Labelled";
  if (ids.some((id) => OTHER_TABS.includes(id)) && allowed.has(senderAddress(e.from))) return "Safe sender";
  if (ids.includes("CATEGORY_UPDATES")) return "Updates";
  return null;
}

function QueueRow({
  email,
  why,
  current,
  ticked,
  canTick,
  onOpen,
  onTick,
  onDelete,
}: {
  email: BoardEmail;
  why: string | null;
  current: boolean;
  ticked: boolean;
  canTick: boolean;
  onOpen: () => void;
  onTick: () => void;
  onDelete: () => void;
}) {
  return (
    <li
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG, email.threadId);
        e.dataTransfer.effectAllowed = "move";
      }}
      className={`list-row group flex items-start gap-2 px-2 py-1.5 ${current ? "ring-2 ring-terracotta" : ""}`}
    >
      <input
        type="checkbox"
        checked={ticked}
        disabled={!canTick}
        onChange={onTick}
        aria-label="Do this one with the email in hand"
        className="mt-1 h-4 w-4 shrink-0 accent-[var(--color-terracotta)] disabled:opacity-30"
      />
      <button onClick={onOpen} className="min-w-0 flex-1 text-left">
        <span className="flex items-baseline gap-1">
          <span className={`min-w-0 flex-1 truncate text-sm ${email.unread ? "font-bold text-ink" : "text-bark"}`}>{senderName(email.from)}</span>
          <span className="shrink-0 text-[0.6875rem] text-muted">{timeAgo(email.date)}</span>
        </span>
        <span className={`block truncate text-sm ${email.unread ? "font-semibold text-ink" : "text-bark"}`}>{email.subject || "(no subject)"}</span>
        {why && <span className="text-[0.6875rem] text-info-ink">{why}</span>}
      </button>
      {/* Straight to the Trash, without opening it (always there on a phone). */}
      <button
        onClick={onDelete}
        className="btn btn-danger btn-icon shrink-0 self-center opacity-100 transition md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100"
        aria-label={`Delete ${email.subject || "this email"}`}
        title="Delete (to Gmail's Trash)"
      >
        🗑
      </button>
    </li>
  );
}

// A label as a big target: pick it (to give several), or send the item straight
// there, archived or on the board. Drag the item onto either half too.
function LabelTile({
  n,
  name,
  color,
  suggested,
  picked,
  onPick,
  onArchive,
  onTrack,
  onDrop,
}: {
  n: number;
  name: string;
  color?: string;
  suggested: boolean;
  picked: boolean;
  onPick: () => void;
  onArchive: () => void;
  onTrack: () => void;
  onDrop: (mode: Mode, threadId: string) => void;
}) {
  const [over, setOver] = useState<Mode | null>(null);
  const parts = name.split("/");
  const half = (mode: Mode) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setOver(mode);
    },
    onDragLeave: () => setOver(null),
    onDrop: (e: React.DragEvent) => {
      setOver(null);
      const id = e.dataTransfer.getData(DRAG);
      if (!id) return;
      e.preventDefault();
      onDrop(mode, id);
    },
  });
  return (
    <div
      className={`card-tactile relative overflow-hidden rounded-xl transition ${picked ? "ring-2 ring-terracotta" : ""}`}
      style={color ? { boxShadow: `inset 4px 0 0 ${color}` } : undefined}
    >
      <button onClick={onPick} aria-pressed={picked} className="flex w-full items-center gap-2 py-2 pr-2 pl-3 text-left" title={`Pick ${parts.join(" › ")} (${n <= 9 ? n : ""})`}>
        <span className="w-4 shrink-0 text-center text-xs font-bold text-faint">{n <= 9 ? n : ""}</span>
        <LabelDot color={color} className="h-2.5 w-2.5 shrink-0" />
        <span className="min-w-0 flex-1">
          {parts.length > 1 && <span className="block truncate text-[0.6875rem] leading-tight text-muted">{parts.slice(0, -1).join(" › ")}</span>}
          <span className="block truncate text-sm leading-tight font-semibold text-ink">{parts[parts.length - 1]}</span>
        </span>
        {suggested && <span className="shrink-0 text-[0.6875rem] font-bold text-terracotta">usual</span>}
        <span className={`shrink-0 text-base ${picked ? "text-terracotta" : "text-faint"}`} aria-hidden>
          {picked ? "✓" : "○"}
        </span>
      </button>
      <div className="grid grid-cols-2 gap-1.5 px-2 pb-2">
        <button
          onClick={onArchive}
          {...half("archive")}
          className={`btn btn-file py-2.5 text-sm ${over === "archive" ? "scale-105 ring-2 ring-[var(--color-act-file)]" : ""}`}
          title={`Archive under ${parts.join(" › ")}`}
        >
          Archive
        </button>
        <button
          onClick={onTrack}
          {...half("track")}
          className={`btn btn-add py-2.5 text-sm ${over === "track" ? "scale-105 ring-2 ring-[var(--color-act-add)]" : ""}`}
          title={`On the board under ${parts.join(" › ")}`}
        >
          Track
        </button>
      </div>
    </div>
  );
}

function UndoBar({ undo, onDone }: { undo: Undo; onDone: () => void }) {
  return (
    <div role="status" className="animate-fade-in flex items-center gap-2 rounded-xl bg-ink px-3 py-2 text-sm text-cream">
      <span className="min-w-0 flex-1 truncate">{undo.text}</span>
      <button
        onClick={() => {
          void undo.run();
          onDone();
        }}
        className="btn shrink-0"
      >
        Undo
      </button>
    </div>
  );
}

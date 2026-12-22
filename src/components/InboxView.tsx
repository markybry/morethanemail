"use client";

import { alike, keywords } from "@/lib/words";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { allowSender, backToInbox, createWorkspace, ignoreSenders, trashCard, triageThreads, unignoreSender, untrashCard, untriageThreads } from "@/app/actions";
import { fetchMoreTriage, fetchRecentlyArchived, suggestLabels } from "@/lib/reads";
import type { LabelSuggestion } from "@/app/actions";
import { cached, isFresh, remember } from "@/lib/clientCache";
import { tracked } from "@/lib/pendingSaves";
import { byCardDate, cardLabelIds, gmailLinkOf, hasOwnLabel, openInGmail, senderAddress } from "@/lib/cards";
import { senderName, timeAgo } from "@/lib/format";
import { cachedInbox, INBOX_CACHE, inboxIsFresh, loadInbox, OTHER_TABS, toTriage, TRIAGE_DRAG, TRIAGE_DROP, type InboxData, type TriageDrop } from "@/lib/inbox";
import type { MailLabel, MailSearch } from "@/lib/mail";
import type { BoardEmail, ThreadSnapshot } from "@/lib/types";
import { useMail } from "./MailContext";
import { ThemeIcon, useTheme } from "./ThemeContext";
import { LabelDot } from "./LabelDot";
import { Loading } from "./Loading";
import { ThreadView } from "./ThreadView";
import { Visitor } from "./Celebrate";
import { GmailIcon } from "./GmailIcon";

// The Inbox: new mail, dealt with once. Each item (or several from one sender)
// is archived onto labels, or put on the board (To do) under them, or deleted.
// A label is either an archive or work being tracked; only here is that asked.
// The switch at the top says which; a label's row then does it in one click.
// The labels on the right read like the sidebar: suggestions first with their
// full path, then every label as the same tree.

const DRAG = TRIAGE_DRAG;
const TILES = 10; // numbered rows: suggestions, or search matches
const SUGGESTED = 6; // suggestion rows shown (fewer when there are fewer)

// What's in hand while dragging: a small chip with the sender and subject. The
// browser's own picture of the big card fades out past its edges, taking the
// subject with it, so you couldn't see what you were dropping.
function dragChip(e: React.DragEvent, email: { from: string; subject: string }, more = 0) {
  const chip = document.createElement("div");
  chip.className = "card-tactile rounded-xl px-3 py-2 text-ink";
  chip.style.cssText = "position:fixed;top:-1000px;left:0;width:260px;pointer-events:none;";
  const who = document.createElement("div");
  who.className = "truncate text-xs text-muted";
  who.textContent = senderName(email.from) + (more > 0 ? ` · +${more} more` : "");
  const what = document.createElement("div");
  what.className = "truncate text-sm font-semibold text-walnut";
  what.textContent = email.subject || "(no subject)";
  chip.append(who, what);
  document.body.append(chip);
  e.dataTransfer.setDragImage(chip, 20, 20);
  setTimeout(() => chip.remove(), 0);
}
// Label suggestions, kept in this tab: what has been filed since changes them, so not for long.
const SUGGEST_CACHE = "inbox:suggest";
const SUGGEST_FRESH_MS = 15 * 60_000;
const SWIPE = 90; // px a card is swiped (phone) before letting go acts
const FRESH_MS = 60_000; // fetched this lately (the app does it when it opens): not asked again

type Mode = "archive" | "track";
type Undo = { text: string; run: () => Promise<void> };

const MODES: Record<Mode, { name: string; btn: string; act: string; hint: string }> = {
  archive: { name: "Archive", btn: "btn-file", act: "var(--color-act-file)", hint: "Out of the Inbox, kept under the label" },
  track: { name: "Track", btn: "btn-add", act: "var(--color-act-add)", hint: "On the board, top of the first list" },
};

const snapshot = (e: BoardEmail): ThreadSnapshot => ({ threadId: e.threadId, subject: e.subject, from: e.from, snippet: e.snippet, date: e.date, labelIds: e.labelIds });
const ownLabels = (e: BoardEmail | undefined) => (e ? cardLabelIds(e).filter((id) => id.startsWith("Label_")) : []);
const count = (n: number) => (n === 1 ? "1 email" : `${n} emails`);

export function InboxView({ ignoredSenders, allowedSenders }: { ignoredSenders: string[]; allowedSenders: string[] }) {
  const { labels, labelNames, colorOf, recentLabels, noteLabelUsed, boardChanged, reloadLabels, setInboxCount } = useMail();
  const { theme } = useTheme();

  // ----- the mail -----
  const [emails, setEmails] = useState<Record<string, BoardEmail>>({});
  const [order, setOrder] = useState<string[]>([]);
  const [sent, setSent] = useState<Set<string>>(new Set()); // conversations the user started
  const [more, setMore] = useState<MailSearch[]>([]);
  const [loaded, setLoaded] = useState(false); // something to show (remembered or fresh)
  const [checking, setChecking] = useState(false); // asking Gmail now
  const [loadingMore, setLoadingMore] = useState(false);
  const [note, setNote] = useState("");
  const [gone, setGone] = useState<Set<string>>(new Set()); // dealt with here (Undo can bring one back)
  const [ignored, setIgnored] = useState(() => new Set(ignoredSenders));
  const [allowed, setAllowed] = useState(() => new Set(allowedSenders));
  const [suggested, setSuggested] = useState<Record<string, LabelSuggestion[]>>({});

  const take = useCallback((list: BoardEmail[], sentList: BoardEmail[], replace = false) => {
    setEmails((prev) => {
      const next = { ...prev };
      for (const e of [...list, ...sentList]) next[e.threadId] = e;
      return next;
    });
    const ids = [...list, ...sentList].map((e) => e.threadId);
    setOrder((prev) => [...new Set(replace ? ids : [...prev, ...ids])]);
    setSent((prev) => new Set([...(replace ? [] : prev), ...sentList.map((e) => e.threadId)]));
  }, []);
  const show = useCallback(
    (d: InboxData) => {
      take(d.list, d.sent, true);
      setMore(d.more);
      setLoaded(true);
    },
    [take],
  );
  // What's remembered shows at once; Gmail is asked unless that was moments ago.
  const load = useCallback(
    async (force = false) => {
      const hit = cachedInbox();
      if (hit) show(hit);
      if (hit && !force && inboxIsFresh(FRESH_MS)) return;
      setChecking(true);
      const r = await loadInbox().finally(() => setChecking(false));
      setLoaded(true);
      if (r.error) return setNote(r.error);
      setNote("");
      if (r.data) show(r.data);
    },
    [show],
  );
  useEffect(() => void load(), [load]);

  const loadMore = async () => {
    if (loadingMore || !more.length) return;
    setLoadingMore(true);
    const res = await fetchMoreTriage(more).finally(() => setLoadingMore(false));
    if (res.error) return setNote(res.error);
    take(res.emails, []);
    setMore(res.more ?? []);
  };

  const queue = useMemo(
    () => order.filter((id) => !gone.has(id) && toTriage(emails[id], ignored, allowed)).sort((a, b) => byCardDate(emails[a], emails[b])),
    [order, emails, gone, ignored, allowed],
  );
  useEffect(() => {
    if (loaded && !checking) setInboxCount(queue.length);
  }, [loaded, checking, queue.length, setInboxCount]);
  // The remembered copy follows what's done here, so coming back doesn't show it again.
  useEffect(() => {
    if (!gone.size) return;
    const hit = cachedInbox();
    if (hit) remember(INBOX_CACHE, { ...hit, list: hit.list.filter((e) => !gone.has(e.threadId)), sent: hit.sent.filter((e) => !gone.has(e.threadId)) });
  }, [gone]);

  // Likely labels for each one (where the sender's mail goes, the same case or
  // subject, open cards with them): offered first, each saying why.
  const asked = useRef(new Set<string>());
  useEffect(() => {
    const items = queue
      .filter((id) => emails[id] && !asked.current.has(id))
      .map((id) => ({ threadId: id, from: emails[id].from, subject: emails[id].subject }));
    if (!items.length) return;
    items.forEach((i) => asked.current.add(i.threadId));
    // Kept in this tab for a while: coming back to the Inbox doesn't ask again.
    const kept = isFresh(SUGGEST_CACHE, SUGGEST_FRESH_MS) ? (cached<Record<string, LabelSuggestion[]>>(SUGGEST_CACHE) ?? {}) : {};
    const known = items.filter((i) => i.threadId in kept);
    if (known.length) setSuggested((prev) => ({ ...prev, ...Object.fromEntries(known.map((i) => [i.threadId, kept[i.threadId]])) }));
    const ask = items.filter((i) => !(i.threadId in kept));
    if (!ask.length) return;
    void suggestLabels(ask)
      .then((r: Record<string, LabelSuggestion[]>) => {
        // Asked and nothing found is remembered too (as an empty list).
        const got = { ...Object.fromEntries(ask.map((i) => [i.threadId, [] as LabelSuggestion[]])), ...r };
        setSuggested((prev) => ({ ...prev, ...got }));
        const now = isFresh(SUGGEST_CACHE, SUGGEST_FRESH_MS) ? (cached<Record<string, LabelSuggestion[]>>(SUGGEST_CACHE) ?? {}) : {};
        remember(SUGGEST_CACHE, { ...now, ...got }, !Object.keys(now).length);
      })
      .catch(() => ask.forEach((i) => asked.current.delete(i.threadId)));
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
  // Those from what's been filed before, then labels whose own name is (near
  // enough) in the subject or the sender's address.
  const likely = useMemo(() => {
    if (!current) return [];
    const found = (suggested[current.threadId] ?? []).filter((x) => labelNames.has(x.id));
    const have = new Set(found.map((x) => x.id));
    const inSubject = keywords(current.subject);
    const inSender = keywords((senderAddress(current.from).split("@")[1] ?? "").replace(/\.(co|com|org|net|gov|ac)\b.*$/, ""));
    const named = [...labelNames]
      .flatMap(([id, path]) => {
        if (!id.startsWith("Label_") || have.has(id)) return [];
        const name = keywords(path.split("/").pop()!);
        const hits = (words: string[]) => name.filter((n) => words.some((w) => alike(n, w))).length;
        const [subject, sender] = [hits(inSubject), hits(inSender)];
        if (!subject && !sender) return [];
        return [{ id, score: Math.max(subject, sender) / name.length, why: subject ? "Named in the subject" : "Named in their address" }];
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
    return [...found, ...named.map(({ id, why }) => ({ id, why }))];
  }, [current, suggested, labelNames]);

  // Others picked to go with it (the same sender's, or ticked in the list).
  const [extra, setExtra] = useState<Set<string>>(new Set());
  const batch = useMemo(() => queue.filter((id) => extra.has(id) && id !== currentId), [queue, extra, currentId]);
  const sameSender = useMemo(() => {
    if (!current) return [];
    const a = senderAddress(current.from);
    return queue.filter((id) => id !== currentId && senderAddress(emails[id].from) === a);
  }, [current, currentId, queue, emails]);
  const allSameSender = sameSender.length > 0 && sameSender.every((id) => extra.has(id));

  // Labels picked to go on as well as the tile clicked: its own to start with.
  const [picked, setPicked] = useState<{ id: string | null; labels: string[] }>({ id: null, labels: [] });
  const chosen = picked.id === currentId ? picked.labels : ownLabels(current);
  const toggleLabel = (labelId: string) => setPicked({ id: currentId, labels: chosen.includes(labelId) ? chosen.filter((l) => l !== labelId) : [...chosen, labelId] });

  const [q, setQ] = useState("");
  const choose = (id: string) => {
    setCur(id);
    setExtra(new Set());
    setQ("");
  };

  // ----- the label tiles -----
  const search = useRef<HTMLInputElement>(null);
  // The numbered rows: search matches while searching (any part of the full
  // path), otherwise suggestions for this email, what's picked, then labels used lately.
  const tiles = useMemo(() => {
    const query = q.trim().toLowerCase();
    const whyOf = (id: string) => likely.find((x) => x.id === id)?.why ?? "";
    if (query) {
      const leaf = (n: string) => (n.split("/").pop() ?? n).toLowerCase();
      return labels
        .filter((l) => l.id.startsWith("Label_") && l.name.toLowerCase().includes(query))
        .sort((a, b) => Number(!leaf(a.name).startsWith(query)) - Number(!leaf(b.name).startsWith(query)) || a.name.localeCompare(b.name))
        .slice(0, TILES)
        .map((l) => ({ id: l.id, why: whyOf(l.id) }));
    }
    const out: { id: string; why: string }[] = [];
    const add = (ids: string[]) => {
      for (const id of ids) if (labelNames.has(id) && !out.some((t) => t.id === id)) out.push({ id, why: whyOf(id) });
    };
    add(likely.map((x) => x.id));
    add(chosen);
    add(recentLabels);
    return out.slice(0, Math.max(SUGGESTED, chosen.length));
  }, [q, labels, labelNames, chosen, likely, recentLabels]);
  // Every label, as the sidebar's tree: top level always shown, opened with ›.
  const tree = useMemo(() => labelTree(labels.filter((l) => l.id.startsWith("Label_"))), [labels]);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggleOpen = (path: string) => setOpen((o) => {
    const next = new Set(o);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    return next;
  });
  const exact = labels.some((l) => l.name.toLowerCase() === q.trim().toLowerCase());
  const [making, setMaking] = useState(false);
  const makeLabel = async () => {
    const name = q.trim();
    if (!name || making) return;
    setMaking(true);
    const res = await createWorkspace(name).finally(() => setMaking(false));
    if (res.error || !res.label) return setError(res.error ?? "Couldn't make that label.");
    reloadLabels(res.label);
    setPicked({ id: currentId, labels: [...chosen, res.label.id] });
    setQ("");
  };

  // ----- acting -----
  const [error, setError] = useState("");
  const [undo, setUndo] = useState<Undo | null>(null);
  const drop = (ids: string[]) => {
    actedAt.current = Date.now();
    setGone((prev) => new Set([...prev, ...ids]));
  };
  const restore = (ids: string[]) => setGone((prev) => new Set([...prev].filter((x) => !ids.includes(x))));
  const nameOf = (id: string) => (labelNames.get(id) ?? "").split("/").join(" › ");

  // Archived lately: any of it back to the Inbox, after Undo has gone.
  const [archived, setArchived] = useState<BoardEmail[]>([]);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const loadArchived = useCallback(() => void fetchRecentlyArchived().then(setArchived, () => {}), []);
  useEffect(loadArchived, [loadArchived]);

  const act = async (how: Mode, ids: string[], labelIds: string[]) => {
    const list = ids.map((id) => emails[id]).filter((e): e is BoardEmail => !!e);
    if (!list.length) return;
    const unique = [...new Set(labelIds)];
    // Tracked work lives under a label: with none, there's nowhere to track it.
    if (how === "track" && list.some((e) => !unique.length && !ownLabels(e).length)) {
      setError("Track needs a label: pick one, then Track.");
      search.current?.focus();
      return;
    }
    // The labels each one didn't have yet, so Undo takes off only those.
    const added = unique.filter((l) => list.some((e) => !cardLabelIds(e).includes(l)));
    setError("");
    drop(ids);
    setExtra(new Set());
    const res = await tracked(triageThreads(list.map(snapshot), unique, how)).catch(() => ({ labelIds: {}, error: "Couldn't save that. Check your connection." }));
    if (res.error) {
      restore(ids);
      return setError(res.error);
    }
    setEmails((prev) => {
      const next = { ...prev };
      for (const [t, l] of Object.entries(res.labelIds)) if (next[t]) next[t] = { ...next[t], labelIds: l };
      return next;
    });
    unique.forEach(noteLabelUsed);
    boardChanged();
    loadArchived();
    setUndo({
      text: `${how === "archive" ? "Archived" : "Tracked"} ${count(ids.length)} · ${unique.length ? unique.map(nameOf).join(", ") : "no label"}`,
      run: async () => {
        const back = await tracked(untriageThreads(ids, added));
        if (back.error) return setError(back.error);
        restore(ids);
        loadArchived();
        setEmails((prev) => {
          const next = { ...prev };
          for (const [t, l] of Object.entries(back.labelIds)) if (next[t]) next[t] = { ...next[t], labelIds: l, hidden: false, homeId: null };
          return next;
        });
        boardChanged();
      },
    });
  };
  const remove = async (ids: string[]) => {
    if (!ids.length) return;
    setError("");
    drop(ids);
    setExtra(new Set());
    const res = await tracked(trashCard(ids)).catch(() => ({ error: "Couldn't delete that. Check your connection." }));
    if (res.error) {
      restore(ids);
      return setError(res.error);
    }
    setUndo({
      text: `Deleted ${count(ids.length)}`,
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
  const sendBack = async (e: BoardEmail) => {
    setArchived((prev) => prev.filter((x) => x.threadId !== e.threadId));
    const res = await tracked(backToInbox([e.threadId])).catch(() => ({ labelIds: {} as Record<string, string[]>, error: "Couldn't do that. Check your connection." }));
    if (res.error) {
      setError(res.error);
      return loadArchived();
    }
    setEmails((prev) => ({ ...prev, [e.threadId]: { ...e, hidden: false, homeId: null, labelIds: res.labelIds[e.threadId] ?? e.labelIds } }));
    setOrder((prev) => (prev.includes(e.threadId) ? prev : [e.threadId, ...prev]));
    restore([e.threadId]);
    choose(e.threadId);
    boardChanged();
  };

  // What an action works on: the item in hand and those picked with it.
  const targets = currentId ? [currentId, ...batch] : [];
  const withLabel = (labelId: string) => [...new Set([...chosen, labelId])];
  const go = (how: Mode, labelIds: string[]) => void act(how, targets, labelIds);
  // Something dragged onto a label's Archive or Track side (or the buttons
  // below, with no label of its own): the item in hand (with its batch), or a row from the list.
  const dropOn = (labelId: string | null, dragged: string, how: Mode) => {
    if (dragged === currentId) return go(how, labelId ? withLabel(labelId) : chosen);
    void act(how, [dragged], labelId ? [...new Set([...ownLabels(emails[dragged]), labelId])] : ownLabels(emails[dragged]));
  };
  // A swipe (phone): its labels, or else the likeliest one.
  const swipeLabels = chosen.length ? chosen : likely.slice(0, 1).map((x) => x.id);
  const canTrack = swipeLabels.length > 0;

  // Dropped on a label in the sidebar: asked, archive or track under it?
  const [ask, setAsk] = useState<TriageDrop | null>(null);
  useEffect(() => {
    const on = (e: Event) => setAsk((e as CustomEvent<TriageDrop>).detail);
    window.addEventListener(TRIAGE_DROP, on);
    return () => window.removeEventListener(TRIAGE_DROP, on);
  }, []);
  const answer = (how: Mode | null) => {
    const a = ask;
    setAsk(null);
    if (!a || !how) return;
    if (a.threadId === currentId) return go(how, withLabel(a.labelId));
    void act(how, [a.threadId], [...new Set([...ownLabels(emails[a.threadId]), a.labelId])]);
  };

  // ----- keys -----
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.altKey || t.closest("input, textarea, select, [contenteditable=true]")) return;
    // Asking archive or track: A, T or Escape answer it, and nothing else happens.
    if (ask) {
      if (e.key === "a" || e.key === "t" || e.key === "Escape") {
        e.preventDefault();
        answer(e.key === "a" ? "archive" : e.key === "t" ? "track" : null);
      }
      return;
    }
    const step = (d: number) => {
      const next = queue[Math.max(0, Math.min(queue.length - 1, curIndex + d))];
      if (next) choose(next);
    };
    const digit = /^Digit([1-9]|0)$/.exec(e.code)?.[1];
    const tile = digit ? tiles[digit === "0" ? 9 : Number(digit) - 1] : undefined;
    if (e.key === "ArrowDown" || e.key === "j") step(1);
    else if (e.key === "ArrowUp" || e.key === "k") step(-1);
    else if (tile && e.shiftKey) toggleLabel(tile.id);
    else if (tile && currentId) go("archive", withLabel(tile.id));
    else if (e.key === "a" && currentId) go("archive", chosen);
    else if (e.key === "t" && currentId) go("track", chosen);
    else if ((e.key === "Delete" || e.key === "#") && currentId) void remove(targets);
    else if (e.key === "g" && current) openInGmail(current);
    else if (e.key === "u" && undo) {
      void undo.run();
      setUndo(null);
    } else if (e.key === "/") search.current?.focus();
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  // Emptied by hand just now: someone comes by to say so.
  const [visit, setVisit] = useState(false);
  const hadMail = useRef(false);
  const actedAt = useRef(0);
  useEffect(() => {
    if (queue.length > 0) hadMail.current = true;
    else if (hadMail.current && !checking) {
      hadMail.current = false;
      if (Date.now() - actedAt.current < 4000) setVisit(true);
    }
  }, [queue.length, checking]);

  const [listOpen, setListOpen] = useState(false); // on a phone, the queue folds away
  const next = curIndex >= 0 ? emails[queue[curIndex + 1]] : undefined;

  // ----- the page -----
  return (
    <div className="flex h-full min-h-0 flex-col max-md:overflow-y-auto md:flex-row">
      {/* The queue. */}
      <aside className="paper flex min-h-0 shrink-0 flex-col border-line md:w-80 md:border-r">
        <div className="flex items-center gap-2 px-4 pt-3 pb-2">
          <h1 className="font-display text-xl font-semibold text-walnut">Inbox</h1>
          <span className="rounded-full bg-terracotta px-2 text-sm font-extrabold text-cream" title="Left to triage">
            {queue.length}
            {more.length > 0 && "+"}
          </span>
          {checking && <Loading text="Checking Gmail" className="ml-1 text-xs" />}
          <button onClick={() => setListOpen((o) => !o)} className="btn ml-auto md:hidden" aria-expanded={listOpen}>
            {listOpen ? "Hide list" : `List (${queue.length})`}
          </button>
        </div>
        {note && <p className="mx-4 mb-2 rounded-lg bg-warn-bg px-2 py-1 text-xs text-warn-ink">{note}</p>}
        <ul className={`min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3 ${listOpen ? "max-md:max-h-[50vh]" : "max-md:hidden"}`}>
          {!loaded && <li className="px-2 py-6 text-center text-sm text-muted">Checking Gmail…</li>}
          {queue.map((id) => (
            <QueueRow
              key={id}
              email={emails[id]}
              why={whyOf(emails[id], sent.has(id), allowed)}
              current={id === currentId}
              ticked={batch.includes(id)}
              canTick={id !== currentId}
              onOpen={() => {
                choose(id);
                setListOpen(false);
              }}
              onTick={() => setExtra((prev) => (prev.has(id) ? new Set([...prev].filter((x) => x !== id)) : new Set([...prev, id])))}
              onDelete={() => void remove([id])}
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
        {archived.length > 0 && (
          <div className={`border-t border-dashed border-line-strong px-2 pt-2 pb-3 ${listOpen || !current ? "" : "max-md:hidden"}`}>
            <button onClick={() => setArchivedOpen((o) => !o)} className="btn w-full justify-between py-1.5" aria-expanded={archivedOpen}>
              <span>Just done</span>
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
                        <span className="mr-1 font-semibold" style={{ color: (e.fresh ? MODES.track : MODES.archive).act }}>{e.fresh ? "Tracked" : "Archived"}</span>
                        {e.subject || "(no subject)"}
                        {ownLabels(e).length > 0 && ` · ${ownLabels(e).map(nameOf).join(", ")}`}
                      </span>
                    </span>
                    <button onClick={() => void sendBack(e)} className="btn btn-file shrink-0" title={e.fresh ? "Off the board and back to the Inbox to triage again (keeps its labels)" : "Back to the Inbox to triage again (keeps its labels)"}>
                      ↩ Back
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </aside>

      {!current ? (
        <div className="flex min-h-[50vh] flex-1 flex-col">
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            {loaded ? (
              <>
                <ThemeIcon icon={theme.icons.sorted} size={56} className="text-5xl" />
                <p className="font-display text-xl font-semibold text-walnut">{theme.text.sorted}</p>
                <p className="text-sm text-muted">Nothing left to triage. New mail comes in here.</p>
              </>
            ) : (
              <Loading big />
            )}
          </div>
          {visit && <Visitor lift={!!undo || !!error} onDone={() => setVisit(false)} />}
        </div>
      ) : (
        <>
          {/* The item in hand: read it here; drag it onto a label, or swipe it (phone). */}
          <section className="flex min-h-0 min-w-0 flex-1 flex-col">
            <SwipeCard
              enabled
              left={{ name: "Archive", color: MODES.archive.act, labels: swipeLabels.map(nameOf) }}
              right={canTrack ? { name: "Track", color: MODES.track.act, labels: swipeLabels.map(nameOf) } : null}
              onLeft={() => go("archive", swipeLabels)}
              onRight={() => go("track", swipeLabels)}
            >
              <div
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(DRAG, current.threadId);
                  e.dataTransfer.effectAllowed = "move";
                  dragChip(e, current, targets.length - 1);
                }}
                className="card-tactile cursor-grab rounded-2xl p-4 active:cursor-grabbing md:p-5"
                title="Drag onto a label"
              >
                <div className="flex items-center gap-3">
                  <Avatar name={senderName(current.from)} color={likely[0] ? colorOf(likely[0].id) : undefined} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="truncate font-semibold text-ink">{senderName(current.from)}</span>
                      <span className="ml-auto shrink-0 text-xs text-muted" title={new Date(current.date).toLocaleString()}>
                        {timeAgo(current.date)}
                      </span>
                    </div>
                    <div className="truncate text-xs text-muted">{senderAddress(current.from)}</div>
                  </div>
                </div>
                <h2 className="mt-3 font-display text-xl leading-snug font-semibold text-walnut md:text-2xl">{current.subject || "(no subject)"}</h2>
                {(whyOf(current, sent.has(current.threadId), allowed) || ownLabels(current).length > 0) && (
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
                  </div>
                )}
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {gmailLinkOf(current) && (
                    <a href={gmailLinkOf(current)!} target="_blank" rel="noreferrer" className="btn" title="Open in Gmail (G)">
                      <GmailIcon />Gmail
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
                  <button onClick={() => void remove(targets)} className="btn btn-danger ml-auto" title="To Gmail's Trash (Delete key)">
                    🗑 Delete{targets.length > 1 ? ` ${targets.length}` : ""}
                  </button>
                </div>
                {sameSender.length > 0 && (
                  <button
                    onClick={() => setExtra(allSameSender ? new Set() : new Set(sameSender))}
                    aria-pressed={allSameSender}
                    className="btn mt-3 w-full py-1.5 text-sm"
                  >
                    {allSameSender ? `✓ Together with ${sameSender.length} more from ${senderName(current.from)}` : `+ ${sameSender.length} more from ${senderName(current.from)}: do them together`}
                  </button>
                )}
                {batch.length > 0 && !allSameSender && <p className="mt-2 text-xs font-semibold text-accent-ink">Together with {batch.length} ticked in the list</p>}
                <p className="mt-3 text-xs text-muted md:hidden">
                  {canTrack ? `Swipe ← archive · track → under ${swipeLabels.map(nameOf).join(", ")}` : "Swipe ← archive · pick a label to track"}
                </p>
              </div>
            </SwipeCard>
            <div className="min-h-0 flex-1 px-3 pb-3 md:overflow-y-auto md:px-5 md:pb-5">
              <div className="paper rounded-2xl border border-line p-3 md:p-4">
                <ThreadView key={current.threadId} threadId={current.threadId} />
              </div>
              {next && (
                <button onClick={() => choose(next.threadId)} className="mt-2 w-full truncate px-1 text-left text-xs text-muted hover:text-terracotta">
                  Next: {senderName(next.from)} – {next.subject || "(no subject)"} ↓
                </button>
              )}
            </div>
          </section>

          {/* Where it goes: Archive or Track, then a label's tile does it. */}
          <aside className="paper flex min-h-0 shrink-0 flex-col border-line md:w-[25rem] md:border-l">
            <div className="space-y-2 px-3 pt-3">
              <p className="px-1 text-xs text-muted">
                Click a label to <b style={{ color: MODES.archive.act }}>archive</b> under it, or its <b style={{ color: MODES.track.act }}>Track</b> to put it on the board
                {targets.length > 1 ? ` (${count(targets.length)})` : ""}. Or drag the email onto either side.
              </p>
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
                  if (e.key === "Enter" && q.trim()) {
                    if (tiles[0]) {
                      go(e.shiftKey ? "track" : "archive", withLabel(tiles[0].id));
                      setQ("");
                    } else if (!exact) void makeLabel();
                  }
                }}
                placeholder="Find or make a label (/)"
                aria-label="Find or make a label"
                className="field w-full rounded-xl px-3 py-2 text-base"
              />
              {q.trim() && !exact && (
                <button onClick={() => void makeLabel()} disabled={making} className="btn btn-add w-full py-1.5 text-sm">
                  + Make label “{q.trim()}”
                </button>
              )}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
              {tiles.length > 0 && (
                <section className="mt-1">
                  <h3 className="px-1 pb-1 text-[0.6875rem] font-bold tracking-wide text-muted uppercase">{q.trim() ? "Matching labels" : "Suggested"}</h3>
                  <ul className="space-y-1">
                    {tiles.map((t, i) => (
                      <TargetRow
                        key={t.id}
                        n={i + 1}
                        name={labelNames.get(t.id) ?? ""}
                        fullPath
                        color={colorOf(t.id)}
                        why={t.why}
                        picked={chosen.includes(t.id)}
                        onArchive={() => go("archive", withLabel(t.id))}
                        onTrack={() => go("track", withLabel(t.id))}
                        onPick={() => toggleLabel(t.id)}
                        onDrop={(how, dragged) => dropOn(t.id, dragged, how)}
                      />
                    ))}
                  </ul>
                </section>
              )}
              {q.trim() && tiles.length === 0 && <p className="px-1 pt-2 text-sm text-muted">No labels match.</p>}
              {!q.trim() && (
                <section className="mt-3">
                  <h3 className="px-1 pb-1 text-[0.6875rem] font-bold tracking-wide text-muted uppercase">All labels</h3>
                  <ul className="space-y-1">
                    {treeRows(tree, open).map(({ node, depth }) => (
                      <TargetRow
                        key={node.path}
                        name={node.path}
                        depth={depth}
                        color={node.label ? colorOf(node.label.id) : undefined}
                        picked={!!node.label && chosen.includes(node.label.id)}
                        subLabels={node.children.length}
                        isOpen={open.has(node.path)}
                        onToggle={() => toggleOpen(node.path)}
                        onArchive={node.label ? () => go("archive", withLabel(node.label!.id)) : () => toggleOpen(node.path)}
                        onTrack={node.label ? () => go("track", withLabel(node.label!.id)) : undefined}
                        onPick={node.label ? () => toggleLabel(node.label!.id) : undefined}
                        onDrop={node.label ? (how, dragged) => dropOn(node.label!.id, dragged, how) : undefined}
                      />
                    ))}
                  </ul>
                </section>
              )}
            </div>
            <div className="space-y-2 border-t border-line p-3">
              {chosen.length > 0 && <p className="truncate px-1 text-xs text-muted">Picked: {chosen.map(nameOf).join(", ")}</p>}
              <div className="grid grid-cols-2 gap-2">
                <DropButton
                  onClick={() => go("archive", chosen)}
                  onDropped={(id) => dropOn(null, id, "archive")}
                  className={`btn ${MODES.archive.btn} w-full py-3 text-base`}
                  title={`Archive ${chosen.length ? "under the labels picked" : "with no label added"} (A)`}
                >
                  ▤ Archive{chosen.length ? "" : " · no label"}
                </DropButton>
                <DropButton
                  onClick={() => go("track", chosen)}
                  onDropped={(id) => dropOn(null, id, "track")}
                  className={`btn ${MODES.track.btn} w-full py-3 text-base ${chosen.length ? "" : "opacity-60"}`}
                  title={chosen.length ? "Track under the labels picked (T)" : "Tracked work lives under a label: pick one above"}
                >
                  ▥ Track
                </DropButton>
              </div>
              <p className="hidden text-[0.6875rem] text-faint md:block">
                Keys: ↑↓ move · 1–0 archive under a label · ⇧+number add a label · A archive · T track · Delete · G Gmail · U undo · / find
              </p>
            </div>
          </aside>
        </>
      )}

      {/* Dropped on a sidebar label: archive or track under it? */}
      {ask && emails[ask.threadId] && (
        <div className="animate-fade-in fixed inset-0 z-50 flex items-center justify-center bg-shadow/40 p-4" onClick={() => answer(null)}>
          <div
            role="dialog"
            aria-label="Archive or track"
            className="paper animate-pop w-full max-w-md rounded-3xl border border-line p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="truncate text-sm text-muted">
              {senderName(emails[ask.threadId].from)} · {emails[ask.threadId].subject || "(no subject)"}
              {ask.threadId === currentId && batch.length > 0 ? ` and ${batch.length} more` : ""}
            </p>
            <h2 className="mt-1 flex items-center gap-2 font-display text-xl font-semibold text-walnut">
              <LabelDot color={colorOf(ask.labelId)} className="h-3 w-3" />
              Under {nameOf(ask.labelId)}
            </h2>
            <div className="mt-4 grid grid-cols-2 gap-3">
              <button onClick={() => answer("archive")} autoFocus className="btn btn-file flex-col py-4 text-lg" title="Out of the Inbox, kept under the label (A)">
                ▤ Archive
                <span className="text-xs font-normal opacity-80">keep for reference</span>
              </button>
              <button onClick={() => answer("track")} className="btn btn-add flex-col py-4 text-lg" title="On the board, top of the first list (T)">
                ▥ Track
                <span className="text-xs font-normal opacity-80">work to do</span>
              </button>
            </div>
            <button onClick={() => answer(null)} className="btn mt-3 w-full py-1.5">
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Undo, and anything that went wrong: floating, where it's seen. */}
      {(undo || error) && (
        <div className="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex justify-center px-4">
          <div role="status" className="animate-rise pointer-events-auto flex max-w-xl items-center gap-3 rounded-2xl bg-ink px-4 py-2.5 text-sm text-cream shadow-xl">
            <span className="min-w-0 flex-1 truncate">{error || undo?.text}</span>
            {undo && !error && (
              <button
                onClick={() => {
                  void undo.run();
                  setUndo(null);
                }}
                className="btn shrink-0"
              >
                Undo
              </button>
            )}
            {error && (
              <button onClick={() => setError("")} className="btn shrink-0" aria-label="Dismiss">
                ✕
              </button>
            )}
          </div>
        </div>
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

// The sender's first letter in a circle, tinted with their usual label's colour.
function Avatar({ name, color }: { name: string; color?: string }) {
  const letter = (name.match(/[A-Za-z0-9]/)?.[0] ?? "?").toUpperCase();
  return (
    <span
      aria-hidden
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full font-display text-lg font-bold text-ink ring-1 ring-black/10"
      style={{ background: color ? `color-mix(in srgb, ${color} 35%, var(--color-cream))` : "var(--color-oat)" }}
    >
      {letter}
    </span>
  );
}

// On a phone, swiped left or right far enough, it acts (the colour behind says which).
function SwipeCard({
  enabled,
  left,
  right,
  onLeft,
  onRight,
  children,
}: {
  enabled: boolean;
  left: { name: string; color: string; labels: string[] };
  right: { name: string; color: string; labels: string[] } | null;
  onLeft: () => void;
  onRight: () => void;
  children: React.ReactNode;
}) {
  const start = useRef<{ x: number; y: number; sideways: boolean | null } | null>(null);
  const [dx, setDx] = useState(0);
  const side = dx < 0 || !right ? left : right;
  const past = Math.abs(dx) >= SWIPE;
  return (
    <div className="relative m-3 md:m-5 md:mb-3">
      {dx !== 0 && (
        <div
          aria-hidden
          className={`absolute inset-0 flex items-center rounded-2xl px-5 text-cream ${dx < 0 ? "justify-end" : "justify-start"}`}
          style={{ background: side.color, opacity: past ? 1 : 0.55 }}
        >
          <span className="text-right font-bold">
            {side.name}
            <span className="block text-xs font-normal">{side.labels.length ? side.labels.join(", ") : "no label"}</span>
          </span>
        </div>
      )}
      <div
        onTouchStart={(e) => {
          if (!enabled) return;
          start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, sideways: null };
        }}
        onTouchMove={(e) => {
          const s = start.current;
          if (!s) return;
          const x = e.touches[0].clientX - s.x;
          const y = e.touches[0].clientY - s.y;
          // Up or down first: it's a scroll, not a swipe.
          if (s.sideways === null && Math.abs(x) + Math.abs(y) > 10) s.sideways = Math.abs(x) > Math.abs(y);
          if (s.sideways) setDx(right ? x : Math.min(0, x));
        }}
        onTouchEnd={() => {
          const d = dx;
          start.current = null;
          setDx(0);
          if (d <= -SWIPE) onLeft();
          else if (d >= SWIPE && right) onRight();
        }}
        className="relative"
        style={{ transform: dx ? `translateX(${dx}px) rotate(${dx / 60}deg)` : undefined, transition: dx ? "none" : "transform 0.2s" }}
      >
        {children}
      </div>
    </div>
  );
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
  const { isRead } = useMail();
  const unread = email.unread && !isRead(email.threadId);
  return (
    <li
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG, email.threadId);
        e.dataTransfer.effectAllowed = "move";
        dragChip(e, email);
      }}
      className={`group relative flex items-start gap-2 overflow-hidden rounded-xl py-2 pr-2 pl-3 transition ${
        current ? "bg-accent-soft shadow-sm ring-1 ring-terracotta/40" : "hover:bg-oat/70"
      }`}
    >
      {current && <span aria-hidden className="absolute inset-y-0 left-0 w-1 bg-terracotta" />}
      <button onClick={onOpen} className="min-w-0 flex-1 text-left">
        <span className="flex items-baseline gap-1.5">
          {unread && <span className="h-1.5 w-1.5 shrink-0 self-center rounded-full bg-terracotta" title="Unread" />}
          <span className={`min-w-0 flex-1 truncate text-sm ${unread ? "font-bold text-ink" : "text-bark"}`}>{senderName(email.from)}</span>
          <span className="shrink-0 text-[0.6875rem] text-muted">{timeAgo(email.date)}</span>
        </span>
        <span className={`block truncate text-sm ${unread ? "font-semibold text-ink" : "text-muted"}`}>{email.subject || "(no subject)"}</span>
        {why && <span className="text-[0.6875rem] font-semibold text-info-ink">{why}</span>}
      </button>
      <span className={`flex shrink-0 flex-col items-center gap-1 self-center ${ticked ? "" : "md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100"}`}>
        {canTick && (
          <input
            type="checkbox"
            checked={ticked}
            onChange={onTick}
            aria-label="Do this one together with the email open"
            title="Do together with the email open"
            className="h-4 w-4 accent-[var(--color-terracotta)]"
          />
        )}
        <button onClick={onDelete} className="btn btn-danger btn-icon" aria-label={`Delete ${email.subject || "this email"}`} title="Delete (to Gmail's Trash)">
          🗑
        </button>
      </span>
    </li>
  );
}

// The labels as a tree, by their names ("Clients/Acme" sits under "Clients").
// A parent that isn't a label itself still shows, to open.
type TreeNode = { segment: string; path: string; label?: MailLabel; children: TreeNode[] };
function labelTree(labels: MailLabel[]): TreeNode[] {
  const root: TreeNode = { segment: "", path: "", children: [] };
  for (const l of [...labels].sort((a, b) => a.name.localeCompare(b.name))) {
    const parts = l.name.split("/");
    let cur = root;
    parts.forEach((segment, i) => {
      const path = parts.slice(0, i + 1).join("/");
      let child = cur.children.find((c) => c.path === path);
      if (!child) {
        child = { segment, path, children: [] };
        cur.children.push(child);
      }
      if (i === parts.length - 1) child.label = l;
      cur = child;
    });
  }
  return root.children;
}

// The rows to show: every top-level label, and the children of each opened one.
function treeRows(nodes: TreeNode[], open: Set<string>, depth = 0): { node: TreeNode; depth: number }[] {
  return nodes.flatMap((node) => [{ node, depth }, ...(open.has(node.path) ? treeRows(node.children, open, depth + 1) : [])]);
}

// One label to put the email under, the same whether clicked or dragged onto:
// the left side (its name) archives under it, the right side (Track) puts it on
// the board under it. + adds it as well without acting yet, to give several. A
// suggestion shows its full path; a row of the tree is indented under its parent.
function TargetRow({
  n,
  name,
  fullPath,
  depth = 0,
  color,
  why,
  picked,
  subLabels = 0,
  isOpen,
  onToggle,
  onArchive,
  onTrack,
  onPick,
  onDrop,
}: {
  n?: number;
  name: string; // the label's whole name, "Clients/JR/Lease"
  fullPath?: boolean;
  depth?: number;
  color?: string;
  why?: string;
  picked: boolean;
  subLabels?: number;
  isOpen?: boolean;
  onToggle?: () => void;
  onArchive: () => void;
  onTrack?: () => void; // none: a parent that isn't a label itself
  onPick?: () => void;
  onDrop?: (mode: Mode, threadId: string) => void;
}) {
  const [over, setOver] = useState<Mode | null>(null);
  const parts = name.split("/");
  const leaf = parts[parts.length - 1];
  const key = n === undefined ? "" : n <= 9 ? String(n) : n === 10 ? "0" : "";
  const side = (mode: Mode) =>
    onDrop
      ? {
          onDragOver: (e: React.DragEvent) => {
            if (!e.dataTransfer.types.includes(DRAG)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            setOver(mode);
          },
          onDragLeave: (e: React.DragEvent) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setOver((o) => (o === mode ? null : o));
          },
          onDrop: (e: React.DragEvent) => {
            setOver(null);
            const id = e.dataTransfer.getData(DRAG);
            if (!id) return;
            e.preventDefault();
            onDrop(mode, id);
          },
        }
      : {};
  // Hovered or dragged over: a tint of the action's colour, the label's own colour kept.
  const lit = (mode: Mode) => ({
    background: `color-mix(in srgb, ${MODES[mode].act} 20%, transparent)`,
    boxShadow: `inset 0 0 0 2px ${MODES[mode].act}`,
  });
  return (
    <li
      className={`card-tactile relative flex min-h-[2.75rem] items-stretch overflow-hidden rounded-xl transition ${picked ? "ring-2 ring-terracotta" : ""}`}
      style={{ marginLeft: `${depth * 1.25}rem` }}
    >
      <span aria-hidden className="absolute inset-y-0 left-0 w-1.5" style={{ background: color }} />
      {/* Archive: the label itself. */}
      <div {...side("archive")} className="flex min-w-0 flex-1 items-stretch transition" style={over === "archive" ? lit("archive") : undefined}>
        <button
          onClick={onArchive}
          className="flex min-w-0 flex-1 items-center gap-2 py-2 pr-2 pl-4 text-left transition"
          onMouseEnter={(e) => onTrack && Object.assign(e.currentTarget.style, lit("archive"))}
          onMouseLeave={(e) => Object.assign(e.currentTarget.style, { background: "", boxShadow: "" })}
          title={onTrack ? `Archive under ${parts.join(" › ")}` : parts.join(" › ")}
        >
          {key && <span className="w-3 shrink-0 font-mono text-xs font-bold opacity-60">{key}</span>}
          <LabelDot color={color} className="h-2.5 w-2.5 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm leading-snug break-words">
              {fullPath && parts.length > 1 && <span className="opacity-70">{parts.slice(0, -1).join(" › ")} › </span>}
              <span className="font-bold">{leaf}</span>
            </span>
            {why && (
              <span className="block truncate text-[0.6875rem] leading-tight font-semibold opacity-70" title={`Suggested: ${why}`}>
                ★ {why}
              </span>
            )}
          </span>
        </button>
        {onPick && (
          <button
            onClick={onPick}
            aria-pressed={picked}
            className={`my-auto mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold transition ${
              picked ? "bg-terracotta text-cream" : "bg-oat text-muted opacity-70 hover:opacity-100"
            }`}
            title={picked ? "Picked: goes on as well as the label clicked" : "Add this label as well (without acting yet)"}
          >
            {picked ? "✓" : "+"}
          </button>
        )}
        {subLabels > 0 && onToggle && (
          <button
            onClick={onToggle}
            aria-expanded={isOpen}
            className="flex w-8 shrink-0 items-center justify-center text-lg font-bold text-muted transition hover:bg-oat hover:text-ink"
            title={isOpen ? "Close its labels" : `Open its ${subLabels} label${subLabels === 1 ? "" : "s"}`}
          >
            <span className={`transition ${isOpen ? "rotate-90" : ""}`}>›</span>
          </button>
        )}
      </div>
      {/* Track: always on the right. */}
      {onTrack ? (
        <button
          {...side("track")}
          onClick={onTrack}
          className="flex w-[4.75rem] shrink-0 items-center justify-center gap-1 border-l border-line text-sm font-bold transition hover:!bg-[var(--color-act-add)] hover:!text-cream"
          style={
            over === "track"
              ? { background: MODES.track.act, color: "var(--color-cream)" }
              : { background: `color-mix(in srgb, ${MODES.track.act} 12%, transparent)`, color: MODES.track.act }
          }
          title={`Track under ${parts.join(" › ")}: on the board, top of the first list`}
        >
          ▥ Track
        </button>
      ) : (
        <span aria-hidden className="w-[4.75rem] shrink-0 border-l border-line" />
      )}
    </li>
  );
}

// A button that takes a dragged email too.
function DropButton({
  onClick,
  onDropped,
  className,
  title,
  children,
}: {
  onClick: () => void;
  onDropped: (threadId: string) => void;
  className: string;
  title: string;
  children: React.ReactNode;
}) {
  const [over, setOver] = useState(false);
  return (
    <button
      onClick={onClick}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DRAG)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const id = e.dataTransfer.getData(DRAG);
        if (!id) return;
        e.preventDefault();
        onDropped(id);
      }}
      className={`${className} ${over ? "scale-[1.02]" : ""} truncate`}
      title={title}
    >
      {children}
    </button>
  );
}

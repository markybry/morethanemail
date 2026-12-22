"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { setPinnedLabels } from "@/app/actions";
import { fetchLabels, fetchPins } from "@/lib/reads";
import type { MailLabel } from "@/lib/mail";
import { sendFromFor, type SendFrom } from "@/lib/sendFrom";
import { makeLabelColorer } from "@/lib/labelColors";
import { inboxIsFresh, loadInbox, toTriage } from "@/lib/inbox";

type MailContextValue = {
  me: string; // the signed-in user's address, to tell their own messages apart
  myName: string; // their name, to tell their own messages apart in a pasted chat
  labels: MailLabel[];
  labelsLoading: boolean; // asking the server for the labels now
  labelNames: Map<string, string>;
  colorOfPath: (path: string) => string;
  colorOf: (labelId: string) => string | undefined;
  // added: a label just made, shown straight away. fresh: the list changed (a label
  // deleted or moved), so the server asks Gmail; removed: labels gone, taken off at once.
  reloadLabels: (added?: MailLabel, change?: { fresh?: boolean; removed?: string[] }) => void;
  pinned: string[]; // label ids pinned to the top of the sidebar
  togglePin: (labelId: string) => void;
  setPins: (labelIds: string[]) => void; // a new order
  openCount: (labelId: string) => number; // open cards carrying the label or a sub-label
  replyCount: (labelId: string) => number; // those with a new reply from someone else
  replyTotal: number; // open cards with a new reply, any label
  reloadPins: () => void;
  // Something on the board changed (a card moved, filed, labelled): what's shown
  // elsewhere (the sidebar's counts, lists kept apart) catches up a moment later.
  boardChanged: () => void;
  changeTick: number; // goes up each time that happens
  recentLabels: string[]; // label ids most recently applied, newest first
  noteLabelUsed: (labelId: string) => void;
  inboxCount: number | null; // mail left to triage, as the Inbox view last counted it (null: not yet)
  setInboxCount: (n: number) => void;
  // Opened in the app, so read in Gmail now: their unread marks go at once.
  isRead: (threadId: string) => boolean;
  noteRead: (threadId: string) => void;
  sendFrom: SendFrom; // the address to send from, per label
  setSendFrom: (rules: SendFrom) => void;
  rightSender: (labelIds: string[]) => string[]; // the addresses to use for something with these labels
};

const RECENT_KEY = "mte.recentLabels";
const LABELS_KEY = "mte.labels";
const INBOX_COUNT_KEY = "mte.inboxCount";
const INBOX_REFRESH_MS = 10 * 60_000; // new mail is rare: each check costs Gmail calls and database operations

const MailContext = createContext<MailContextValue | null>(null);

// The user's Gmail labels, shared by the sidebar tree and the email cards' label chips.
export function MailProvider({
  me,
  myName = "",
  senders,
  initialSendFrom = {},
  children,
}: {
  me: string;
  myName?: string;
  senders?: { ignored: string[]; allowed: string[] }; // for counting the Inbox
  initialSendFrom?: SendFrom;
  children: React.ReactNode;
}) {
  const [labels, setLabels] = useState<MailLabel[]>([]);
  const [labelsLoading, setLabelsLoading] = useState(true);
  const [sendFrom, setSendFrom] = useState(initialSendFrom);

  // Last time's labels show straight away (kept in this browser, per account);
  // the server's copy replaces them.
  const labelsKey = `${LABELS_KEY}:${me}`;
  const known = useRef<string[]>([]);
  const loadSeq = useRef(0);
  const reloadLabels = useCallback((added?: MailLabel, change?: { fresh?: boolean; removed?: string[] }) => {
    const removed = new Set(change?.removed ?? []);
    if (removed.size) {
      known.current = known.current.filter((id) => !removed.has(id));
      setLabels((prev) => prev.filter((l) => !removed.has(l.id)));
    }
    if (added && !known.current.includes(added.id)) {
      known.current = [...known.current, added.id];
      setLabels((prev) => (prev.some((l) => l.id === added.id) ? prev : [...prev, added].sort((x, y) => x.name.localeCompare(y.name))));
    }
    // Only the latest answer counts: one asked before the label was made may come back after.
    const seq = ++loadSeq.current;
    setLabelsLoading(true);
    void fetchLabels(known.current, !!change?.fresh)
      .then((r) => {
        if (seq !== loadSeq.current) return;
        if (!r.labels.length && r.error) return; // keep what's shown rather than blank it
        known.current = r.labels.map((l) => l.id);
        setLabels(r.labels);
        try {
          localStorage.setItem(labelsKey, JSON.stringify(r.labels));
        } catch {}
      })
      .catch(() => {})
      .finally(() => {
        if (seq === loadSeq.current) setLabelsLoading(false);
      });
  }, [labelsKey]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(labelsKey);
      if (saved) {
        const list = JSON.parse(saved) as MailLabel[];
        known.current = list.map((l) => l.id);
        setLabels(list);
      }
    } catch {}
    reloadLabels();
  }, [labelsKey, reloadLabels]);

  const labelNames = useMemo(() => new Map(labels.map((l) => [l.id, l.name])), [labels]);
  const rightSender = useCallback((labelIds: string[]) => sendFromFor(labelIds, (id) => labelNames.get(id), sendFrom), [labelNames, sendFrom]);

  const [readNow, setReadNow] = useState<Set<string>>(new Set());
  const isRead = useCallback((threadId: string) => readNow.has(threadId), [readNow]);
  const noteRead = useCallback(
    (threadId: string) => {
      setReadNow((prev) => new Set(prev).add(threadId));
      reloadLabels(); // the labels' unread counts drop
    },
    [reloadLabels],
  );

  // Pinned labels, and the labels on each open card for their counts.
  const [pinned, setPinned] = useState<string[]>([]);
  const [openCards, setOpenCards] = useState<string[][]>([]);
  const [replyCards, setReplyCards] = useState<string[][]>([]);
  const reloadPins = useCallback(() => {
    void fetchPins()
      .then((r) => {
        setPinned(r.pinned);
        setOpenCards(r.open);
        setReplyCards(r.replies);
      })
      .catch(() => {});
  }, []);
  useEffect(() => reloadPins(), [reloadPins]);
  const [changeTick, setChangeTick] = useState(0);
  const changeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const boardChanged = useCallback(() => {
    if (changeTimer.current) clearTimeout(changeTimer.current);
    changeTimer.current = setTimeout(() => {
      changeTimer.current = null;
      reloadPins();
      setChangeTick((n) => n + 1);
    }, 700);
  }, [reloadPins]);
  const togglePin = useCallback((labelId: string) => {
    setPinned((prev) => {
      const next = prev.includes(labelId) ? prev.filter((x) => x !== labelId) : [...prev, labelId];
      void setPinnedLabels(next).catch(() => setPinned(prev));
      return next;
    });
  }, []);
  const setPins = useCallback((labelIds: string[]) => {
    setPinned((prev) => {
      void setPinnedLabels(labelIds).catch(() => setPinned(prev));
      return labelIds;
    });
  }, []);
  // Cards carrying the label or a sub-label, out of a list of their label sets.
  const countIn = useCallback(
    (cards: string[][], labelId: string) => {
      const name = labelNames.get(labelId);
      if (!name) return 0;
      const inside = (id: string) => id === labelId || !!labelNames.get(id)?.startsWith(`${name}/`);
      return cards.filter((ids) => ids.some(inside)).length;
    },
    [labelNames],
  );
  const openCount = useCallback((labelId: string) => countIn(openCards, labelId), [countIn, openCards]);
  const replyCount = useCallback((labelId: string) => countIn(replyCards, labelId), [countIn, replyCards]);
  // Labels applied lately, offered first when labelling (this browser only).
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
      if (Array.isArray(v)) setRecent(v.filter((x) => typeof x === "string"));
    } catch {}
  }, []);
  const noteLabelUsed = useCallback((labelId: string) => {
    if (!labelId.startsWith("Label_")) return;
    setRecent((prev) => {
      const next = [labelId, ...prev.filter((x) => x !== labelId)].slice(0, 12);
      try {
        localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);
  const recentLabels = useMemo(() => recent.filter((id) => labelNames.has(id)), [recent, labelNames]);
  // The Inbox's count in the sidebar: as last counted (kept in this browser), so
  // it shows before the Inbox view is opened again.
  const countKey = `${INBOX_COUNT_KEY}:${me}`;
  const [inboxCount, setCount] = useState<number | null>(null);
  useEffect(() => {
    try {
      const v = Number(localStorage.getItem(countKey));
      if (localStorage.getItem(countKey) !== null && Number.isFinite(v)) setCount(v);
    } catch {}
  }, [countKey]);
  const setInboxCount = useCallback(
    (n: number) => {
      setCount(n);
      try {
        localStorage.setItem(countKey, String(n));
      } catch {}
    },
    [countKey],
  );
  // The Inbox is fetched quietly when the app opens, and again when the tab comes
  // back after a while: the count is live, and the Inbox shows its mail at once.
  const sendersRef = useRef(senders);
  useEffect(() => {
    sendersRef.current = senders;
  });
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== "visible" || inboxIsFresh(INBOX_REFRESH_MS)) return;
      void loadInbox().then((r) => {
        if (!r.data) return;
        const ignored = new Set(sendersRef.current?.ignored ?? []);
        const allowed = new Set(sendersRef.current?.allowed ?? []);
        const all = [...r.data.list, ...r.data.sent];
        setInboxCount(new Set(all.filter((e) => toTriage(e, ignored, allowed)).map((e) => e.threadId)).size);
      });
    };
    check();
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  }, [setInboxCount]);
  const colorOfPath = useMemo(() => makeLabelColorer(labels), [labels]);
  const colorOf = useCallback(
    (labelId: string) => {
      const name = labelNames.get(labelId);
      return name ? colorOfPath(name) : undefined;
    },
    [labelNames, colorOfPath],
  );

  return (
    <MailContext.Provider value={{ me, myName, labels, labelsLoading, labelNames, colorOfPath, colorOf, reloadLabels, pinned, togglePin, setPins, openCount, replyCount, replyTotal: replyCards.length, reloadPins, boardChanged, changeTick, recentLabels, noteLabelUsed, inboxCount, setInboxCount, isRead, noteRead, sendFrom, setSendFrom, rightSender }}>
      {children}
    </MailContext.Provider>
  );
}

export function useMail() {
  const ctx = useContext(MailContext);
  if (!ctx) throw new Error("useMail must be used inside MailProvider");
  return ctx;
}

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchChatMessages, renameChat, setChatLabels, setMessagesSorted } from "@/app/actions";
import type { ChatDTO, ChatMessageDTO } from "@/lib/types";
import { useStoredFlag } from "@/lib/stored";
import { Drawer, DrawerHeader } from "./Drawer";
import { useMail } from "./MailContext";
import { Loading } from "./Loading";
import { FoldHeader } from "./PanelToggle";
import { LabelDot } from "./LabelDot";

// A silence this long starts a new burst: chats have no subjects, but they come
// in bursts, and a burst is usually one topic. Ticking refines it.
const BURST_GAP_MS = 3 * 60 * 60 * 1000;

export type CardOption = { threadId: string; title: string; status?: string };

// One chat, read like an inbox: its messages in bursts, the ones still to sort
// marked. Tick messages to make a card of them, add them to a card, or mark them
// sorted (dealt with, no card needed). The chat's labels go on cards made from it.
export function ChatPanel({
  chat,
  cards,
  onClose,
  onChanged,
  onNewCard,
  onAddToCard,
  onOpenCard,
  onImport,
  note,
}: {
  chat: ChatDTO;
  note?: string; // what the last import did ("3 new messages, 40 already there")
  cards: CardOption[]; // cards on the board, to add messages to
  onClose: () => void;
  onChanged: () => void; // something about the chat changed: its list reloads
  onNewCard: (messageIds: string[], title: string) => Promise<string | undefined>; // an error, if any
  onAddToCard: (cardId: string, messageIds: string[]) => Promise<string | undefined>;
  onOpenCard: (cardId: string) => void;
  onImport: () => void; // import more into this chat
}) {
  const { labels, labelNames, colorOf } = useMail();
  const [messages, setMessages] = useState<ChatMessageDTO[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [onlyToSort, toggleOnlyToSort] = useStoredFlag("mte.chatOnlyToSort", true);
  const [labelIds, setLabelIds] = useState(chat.labelIds);
  const [name, setName] = useState(chat.name);

  const load = useCallback(() => {
    void fetchChatMessages(chat.id).then(setMessages, () => setError("Couldn't load the chat."));
  }, [chat.id]);
  useEffect(load, [load]);

  // Bursts of messages, newest first; each oldest-first inside.
  const bursts = useMemo(() => {
    const out: ChatMessageDTO[][] = [];
    for (const m of messages ?? []) {
      const cur = out[out.length - 1];
      const prev = cur?.[cur.length - 1];
      if (cur && prev && Date.parse(m.sentAt) - Date.parse(prev.sentAt) < BURST_GAP_MS) cur.push(m);
      else out.push([m]);
    }
    return out.reverse().filter((b) => !onlyToSort || b.some((m) => !m.sorted));
  }, [messages, onlyToSort]);
  const toSort = (messages ?? []).filter((m) => !m.sorted).length;

  const pick = (ids: string[], on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  const pickedList = (messages ?? []).filter((m) => picked.has(m.id));
  const suggested = pickedList[0]?.text.split("\n")[0].slice(0, 70) ?? "";

  const run = async (fn: () => Promise<string | undefined | void>) => {
    setBusy(true);
    setError("");
    const err = await fn().catch(() => "Couldn't save that. Check your connection and try again.");
    setBusy(false);
    if (err) return setError(err);
    setPicked(new Set());
    setTitle("");
    load();
    onChanged();
  };

  const saveLabels = (next: string[]) => {
    const before = labelIds;
    setLabelIds(next);
    void setChatLabels(chat.id, next).then(onChanged, () => {
      setLabelIds(before);
      setError("Couldn't change the labels.");
    });
  };

  return (
    <Drawer onClose={onClose}>
      <DrawerHeader onClose={onClose}>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            if (name.trim() && name.trim() !== chat.name)
              void renameChat(chat.id, name).then((r) => (r.error ? (setError(r.error), setName(chat.name)) : onChanged()));
            else setName(chat.name);
          }}
          className="w-full bg-transparent text-xl font-semibold text-walnut outline-none"
          aria-label="Chat name"
        />
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-muted">
          <span>💬 WhatsApp · {messages ? `${messages.length} messages, ${toSort} to sort` : "…"}</span>
          <button onClick={onImport} className="btn">
            Import more
          </button>
          <button onClick={toggleOnlyToSort} aria-pressed={!onlyToSort} className="btn" title="Show the messages already on cards or sorted too">
            {onlyToSort ? "Show all" : "Only to sort"}
          </button>
        </div>
        {/* The chat's labels: cards made from it start with them, and it shows on their boards. */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {labelIds.map((id) => (
            <span key={id} className="inline-flex items-center gap-1 rounded-md border border-line bg-row px-2 py-0.5 text-xs text-bark">
              <LabelDot color={colorOf(id)} className="h-2 w-2" />
              {(labelNames.get(id) ?? id).split("/").join(" › ")}
              <button onClick={() => saveLabels(labelIds.filter((x) => x !== id))} className="btn btn-icon btn-danger" title="Take this label off the chat">
                <span className="glyph">✕</span>
              </button>
            </span>
          ))}
          <select
            value=""
            onChange={(e) => e.target.value && saveLabels([...labelIds, e.target.value])}
            className="field rounded-lg px-2 py-0.5 text-xs text-bark"
            aria-label="Add a label to the chat"
          >
            <option value="">+ Label the chat…</option>
            {labels
              .filter((l) => !labelIds.includes(l.id))
              .map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name.split("/").join(" › ")}
                </option>
              ))}
          </select>
        </div>
      </DrawerHeader>

      <div className="flex-1 space-y-4 px-5 py-4">
        {note && <p className="rounded-lg bg-ok-bg px-3 py-1.5 text-sm text-ok-ink">Imported: {note}</p>}
        {!messages && !error && <Loading />}
        {messages && bursts.length === 0 && (
          <p className="text-sm text-muted">{onlyToSort ? "Everything in this chat is sorted." : "No messages yet: import some."}</p>
        )}
        {bursts.map((b) => {
          const open = b.filter((m) => !m.sorted);
          const all = open.every((m) => picked.has(m.id)) && open.length > 0;
          return (
            <section key={b[0].id} className="rounded-2xl border border-line bg-paper p-2">
              <header className="mb-1 flex flex-wrap items-center gap-2 px-1 text-xs text-muted">
                {open.length > 0 && (
                  <input
                    type="checkbox"
                    checked={all}
                    onChange={(e) => pick(open.map((m) => m.id), e.target.checked)}
                    aria-label="Tick this burst's messages"
                    className="h-3.5 w-3.5 accent-terracotta"
                  />
                )}
                <span className="font-semibold text-bark">{when(b[0].sentAt)}</span>
                <span>
                  {b.length} message{b.length === 1 ? "" : "s"}
                  {open.length > 0 && open.length < b.length && ` · ${open.length} to sort`}
                </span>
                {open.length > 0 && (
                  <button
                    disabled={busy}
                    onClick={() => run(() => onNewCard(open.map((m) => m.id), open[0].text.split("\n")[0].slice(0, 70)))}
                    className="btn btn-add ml-auto"
                    title="A card from this burst's messages still to sort"
                  >
                    Make a card
                  </button>
                )}
              </header>
              <ul className="space-y-1">
                {b.map((m) => (
                  <li key={m.id} className={`flex items-start gap-2 rounded-lg px-1 py-0.5 ${m.sorted ? "opacity-60" : ""} ${picked.has(m.id) ? "bg-accent-soft/60" : ""}`}>
                    <input
                      type="checkbox"
                      checked={picked.has(m.id)}
                      onChange={(e) => pick([m.id], e.target.checked)}
                      aria-label="Tick this message"
                      className="mt-1 h-3.5 w-3.5 shrink-0 accent-terracotta"
                    />
                    <div className="min-w-0 flex-1 text-sm">
                      <span className="font-semibold text-walnut">{m.sender || "?"}</span>{" "}
                      <span className="text-xs text-muted">{time(m.sentAt)}</span>
                      {m.cardId && (
                        <button onClick={() => onOpenCard(m.cardId!)} className="ml-1.5 rounded-full bg-info-bg px-2 text-[0.6875rem] font-semibold text-info-ink" title="On this card">
                          ▣ {m.cardTitle}
                        </button>
                      )}
                      {!m.cardId && m.sorted && <span className="ml-1.5 text-[0.6875rem] text-muted">sorted</span>}
                      <p className="break-words whitespace-pre-wrap text-ink">{m.text}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>

      {/* What to do with the ticked messages. */}
      {(picked.size > 0 || error) && (
        <div className="sticky bottom-0 space-y-2 border-t border-dashed border-line-strong bg-cream px-5 py-3">
          {error && <p className="text-xs text-bad-ink">{error}</p>}
          {picked.size > 0 && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-bark">{picked.size} ticked</span>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={suggested || "Card title"}
                  className="field min-w-40 flex-1 rounded-lg px-2 py-1 text-sm"
                  aria-label="Title for a new card"
                />
                <button disabled={busy} onClick={() => run(() => onNewCard([...picked], title.trim() || suggested))} className="btn btn-add">
                  New card
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value=""
                  disabled={busy || cards.length === 0}
                  onChange={(e) => e.target.value && run(() => onAddToCard(e.target.value, [...picked]))}
                  className="field min-w-0 flex-1 rounded-lg px-2 py-1 text-xs text-bark"
                  aria-label="Add to a card"
                >
                  <option value="">{cards.length ? "Add to a card on the board…" : "No cards on the board yet"}</option>
                  {cards.map((c) => (
                    <option key={c.threadId} value={c.threadId}>
                      {c.title}
                      {c.status ? ` · ${c.status}` : ""}
                    </option>
                  ))}
                </select>
                <button disabled={busy} onClick={() => run(() => setMessagesSorted([...picked], true))} className="btn" title="Dealt with: no card needed">
                  Mark sorted
                </button>
                <button onClick={() => setPicked(new Set())} className="btn">
                  Clear
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </Drawer>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// In the side panel, after triage: the chats with messages to sort, newest
// first. Sorted ones are out of the way behind "N sorted", to open one again.
// Folded, it's just its header. Nothing imported yet: it doesn't show (importing
// is in Settings).
// Today's WhatsApp part: chats with messages to sort, open; folded when nothing
// is waiting. Importing more messages starts here too.
export function ChatList({ chats, onOpen, onImport }: { chats: ChatDTO[]; onOpen: (chat: ChatDTO) => void; onImport: () => void }) {
  const [showSorted, setShowSorted] = useState(false);
  const toSort = chats.reduce((n, c) => n + c.toSort, 0);
  const [open, setOpen] = useState(toSort > 0);
  // Messages to sort open it again (after an import, say).
  useEffect(() => {
    if (toSort > 0) setOpen(true);
  }, [toSort]);
  const newest = (a: ChatDTO, b: ChatDTO) => (b.last?.sentAt ?? "").localeCompare(a.last?.sentAt ?? "");
  const pending = chats.filter((c) => c.toSort > 0).sort(newest);
  const sorted = chats.filter((c) => c.toSort === 0).sort(newest);
  const shown = showSorted ? [...pending, ...sorted] : pending;
  return (
    <section aria-label="WhatsApp chats" className={`px-3 ${open ? "py-2.5" : "py-1.5"}`}>
      <FoldHeader title="WhatsApp" open={open} onToggle={() => setOpen((v) => !v)} hint="Chats imported from WhatsApp: split their messages out onto cards">
        <span className="text-xs font-semibold text-muted">{toSort ? `${toSort} to sort` : ""}</span>
      </FoldHeader>
      {open && (
        <ul className="mt-2 space-y-1.5">
          {shown.map((c) => (
            <li key={c.id} className="list-row">
              <button onClick={() => onOpen(c)} className="flex w-full items-baseline gap-2 px-3 py-2 text-left">
                <div className="min-w-0 flex-1">
                  <div className={`truncate text-sm ${c.toSort ? "font-semibold text-walnut" : "text-bark"}`}>💬 {c.name}</div>
                  {c.last && (
                    <div className="truncate text-xs text-muted">
                      {c.last.sender ? `${c.last.sender}: ` : ""}
                      {c.last.text}
                    </div>
                  )}
                </div>
                <span className="shrink-0 text-xs text-muted">{c.toSort ? `${c.toSort} to sort` : "sorted"}</span>
              </button>
            </li>
          ))}
          <li className="flex flex-wrap gap-1.5">
            <button onClick={onImport} className="btn btn-add text-xs">
              + Import messages
            </button>
            {sorted.length > 0 && (
              <button onClick={() => setShowSorted((v) => !v)} className="btn text-xs" aria-expanded={showSorted}>
                {showSorted ? "Hide sorted chats" : `${sorted.length} sorted chat${sorted.length === 1 ? "" : "s"}`}
              </button>
            )}
          </li>
        </ul>
      )}
    </section>
  );
}

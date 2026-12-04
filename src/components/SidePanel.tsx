"use client";

import { useEffect, useState } from "react";
import { LabelEdge } from "./LabelEdge";
import { cardLabelIds } from "@/lib/cards";
import type { BoardEmail } from "@/lib/types";
import { fetchRecentlyOpened, type RecentOpen } from "@/app/actions";
import { senderName } from "@/lib/format";
import { useStoredFlag } from "@/lib/stored";
import { cached, remember } from "@/lib/clientCache";
import type { Due } from "./DuePicker";
import { lateCount, SIDE_DELAY_MS, TaskList, useTaskRows, type OnBoard } from "./TaskList";

const OPENED_KEY = "recentlyOpened";
import { FoldHeader } from "./PanelToggle";
import { Loading, Spinner } from "./Loading";

// Beside every view (a column of its own on phones), seen through the open
// label: triage first (on the lanes, where most of the reading happens), then
// WhatsApp chats, tasks and new replies. Each part folds, and stays folded; one
// with nothing in it doesn't show. (Sent mail awaiting an answer, and cards
// waiting too long, move to Waiting and Blocked by themselves.)
export function SidePanel({
  onBoard,
  live,
  gone,
  inLensIds,
  toggleTask,
  onOpen,
  labelName,
  onCreateTask,
  chats,
  openId,
}: {
  onBoard: OnBoard[]; // cards in a status, already filtered to the label
  live: Record<string, BoardEmail>; // everything the board has loaded
  gone: Set<string>; // deleted just now
  inLensIds: (labelIds: string[]) => boolean; // under the open label (always true for All)
  toggleTask: (cardId: string, taskId: string, done: boolean) => void;
  onOpen: (threadId: string) => void;
  labelName: string | null; // null on All
  onCreateTask: (title: string, due: Due) => Promise<unknown>;
  chats?: React.ReactNode; // instant-message chats (WhatsApp) with messages to sort
  openId: string | null; // the card open now: "Opened today" catches up when it closes
}) {
  const tasks = useTaskRows(onBoard, live, gone, inLensIds);
  const late = lateCount(tasks.rows);
  const replies = onBoard.filter((x) => x.card.newReply);

  // Tickets opened today, under the open label, newest first: fetched again each
  // time a card is closed (opening one is what puts it here).
  const [opened, setOpened] = useState<RecentOpen[] | null>(() => cached<RecentOpen[]>(OPENED_KEY) ?? null);
  const [openedLoading, setOpenedLoading] = useState(true);
  useEffect(() => {
    if (openId) return;
    let on = true;
    setOpenedLoading(true);
    const t = setTimeout(() => {
      void fetchRecentlyOpened()
        .then((list) => {
          remember(OPENED_KEY, list, true);
          if (on) setOpened(list);
        })
        .catch(() => {})
        .finally(() => on && setOpenedLoading(false));
    }, SIDE_DELAY_MS);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [openId]);
  // Still asking the server: a spinner by the heading, and a line while there's nothing yet.
  const loading = openedLoading || tasks.loading;
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const openedToday = (opened ?? []).filter((r) => new Date(r.at) >= midnight && !gone.has(r.threadId) && inLensIds(r.labelIds));
  const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  return (
    <div className="divide-y divide-dashed divide-line-strong">
      {/* What needs you now: opened today, new replies, tasks, then WhatsApp chats (the least pressing). */}
      <div className="flex items-center gap-2 px-3 pt-3 pb-2">
        <h2 className="font-display text-xl leading-tight font-bold text-ink">Today</h2>
        {loading && <Spinner label="Catching up" />}
      </div>
      {loading && opened === null && <Loading text="Loading today" />}
      <Section id="opened" title="Opened today" count={openedToday.length} hint="Tickets you've opened today, under this label">
        <ul className="space-y-1.5">
          {openedToday.map((r) => (
            <Line
              key={r.threadId}
              title={live[r.threadId]?.title ?? r.title}
              from={r.from}
              right={clock(r.at)}
              labelIds={live[r.threadId] ? cardLabelIds(live[r.threadId]) : r.labelIds}
              onClick={() => onOpen(r.threadId)}
            />
          ))}
        </ul>
      </Section>
      <Section id="replies" title="New replies" count={replies.length}>
        <CardRows rows={replies.map(({ card, status }) => ({ card, right: status }))} onOpen={onOpen} empty="No new replies on these cards." />
      </Section>
      <Section id="tasks" keep title="Tasks" count={tasks.rows.length} alert={late ? `${late} overdue` : undefined}>
        <TaskList
          rows={tasks.rows}
          labelName={labelName}
          onCreate={onCreateTask}
          onDone={(cardId, taskId) => (live[cardId] ? toggleTask(cardId, taskId, true) : tasks.finish(cardId, taskId))}
          onOpen={onOpen}
        />
      </Section>
      {chats}
    </div>
  );
}

function Section({
  id,
  title,
  count,
  alert,
  hint,
  keep = false,
  children,
}: {
  id: string;
  title: string;
  count: number | null;
  alert?: string;
  hint?: string;
  keep?: boolean; // stays open when empty (there's something to type in)
  children: React.ReactNode;
}) {
  // Empty sections don't show at all (Tasks stays: there's something to type in).
  const [open, toggle] = useStoredFlag(`mte.side.${id}`, true);
  if (!keep && !count) return null;
  return (
    <section aria-label={title} className={`px-3 ${open ? "py-2.5" : "py-1.5"}`}>
      <FoldHeader title={title} open={open} onToggle={toggle} hint={hint}>
        {count !== null && <span className="text-xs font-semibold text-muted">{count}</span>}
        {alert && <span className="rounded-full bg-bad-bg px-2 py-0.5 text-[0.6875rem] font-bold text-bad-ink">{alert}</span>}
      </FoldHeader>
      {/* Kept while folded, so its count stays right. */}
      <div className="mt-2" hidden={!open}>
        {children}
      </div>
    </section>
  );
}

function CardRows({ rows, onOpen, empty }: { rows: { card: BoardEmail; right: string }[]; onOpen: (threadId: string) => void; empty: string }) {
  if (rows.length === 0) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <ul className="space-y-1.5">
      {rows.map(({ card, right }) => (
        <Line key={card.threadId} title={card.title} from={(card.threads[0] ?? card).from} right={right} labelIds={cardLabelIds(card)} onClick={() => onOpen(card.threadId)} />
      ))}
    </ul>
  );
}

function Line({ title, from, right, labelIds, onClick }: { title: string; from: string; right: string; labelIds: string[]; onClick: () => void }) {
  return (
    <li className="list-row relative overflow-hidden">
      <LabelEdge labelIds={labelIds} />
      <button onClick={onClick} className="flex w-full items-baseline gap-2 py-2 pr-3 pl-4 text-left">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm text-walnut">{title}</div>
          <div className="truncate text-xs text-muted">{senderName(from)}</div>
        </div>
        <span className="max-w-[45%] shrink-0 truncate text-xs text-muted">{right}</span>
      </button>
    </li>
  );
}

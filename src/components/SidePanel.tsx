"use client";

import { useEffect, useState } from "react";
import { LabelEdge } from "./LabelEdge";
import type { CardFocus } from "@/lib/cardFocus";
import { cardLabelIds } from "@/lib/cards";
import type { BoardEmail } from "@/lib/types";
import { type RecentOpen, type TodayEvent } from "@/app/actions";
import { fetchRecentlyOpened, fetchTodayEvents } from "@/lib/reads";
import { senderName } from "@/lib/format";
import { useStoredFlag } from "@/lib/stored";
import { cached, remember } from "@/lib/clientCache";
import type { Due } from "./DuePicker";
import { isLate, SIDE_DELAY_MS, TaskList, TaskRows, useTaskRows, type OnBoard } from "./TaskList";
import { WaitingForReplies } from "./WaitingForReplies";
import Link from "next/link";
import { ChaseList } from "./ChaseList";
import { chaseList, taskIsMine } from "@/lib/chase";
import type { ChaseLog } from "@/lib/chaseSave";
import { dayOf } from "@/lib/day";
import { useMail } from "./MailContext";

const OPENED_KEY = "recentlyOpened";
const EVENTS_KEY = "todayEvents";
import { FoldHeader } from "./PanelToggle";
import { Loading, Spinner } from "./Loading";

// Beside every view (a column of its own on phones), seen through the open
// label: people to chase, sent mail waiting for a reply, overdue tasks, today's calendar, tasks,
// new replies, then opened today and WhatsApp chats. Each part folds, and stays
// folded; one with nothing in it doesn't show.
export function SidePanel({
  onBoard,
  live,
  gone,
  inLensIds,
  toggleTask,
  onChase,
  inView,
  onOpen,
  labelName,
  summaryHref,
  onCreateTask,
  chats,
  openId,
}: {
  onBoard: OnBoard[]; // cards in a status, already filtered to the label
  live: Record<string, BoardEmail>; // everything the board has loaded
  gone: Set<string>; // deleted just now
  inLensIds: (labelIds: string[]) => boolean; // under the open label (always true for All)
  toggleTask: (cardId: string, taskId: string, done: boolean) => void;
  onChase: (card: BoardEmail, log: ChaseLog) => void;
  inView: Set<string> | null; // cards the Next step columns already sort by whose move it is: not listed twice
  onOpen: (threadId: string, focus?: CardFocus) => void;
  labelName: string | null; // null on All
  summaryHref: string | null; // the open label's summary page (on phones; the board's header has it otherwise)
  onCreateTask: (title: string, due: Due) => Promise<unknown>;
  chats?: React.ReactNode; // instant-message chats (WhatsApp) with messages to sort
  openId: string | null; // the card open now: "Opened today" catches up when it closes
}) {
  const tasks = useTaskRows(onBoard, live, gone, inLensIds);
  const { myName } = useMail();
  // People to chase: cards in a list, and those off the board with tasks still open.
  const chase = chaseList([...onBoard.map((x) => x.card), ...tasks.offBoard], { today: dayOf(new Date()), now: new Date(), myName }).filter((x) => !inView?.has(x.card.threadId));
  const chasing = new Set(chase.map((x) => x.card.threadId));
  const chasedTasks = new Set(chase.flatMap((x) => x.tasks.map((t) => t.id)));
  // Your own tasks, apart from the ones other people (or an agent) are doing.
  const mine = tasks.rows.filter((r) => taskIsMine(r.task, myName));
  const theirs = tasks.rows.filter((r) => !taskIsMine(r.task, myName) && !chasedTasks.has(r.task.id) && !inView?.has(r.card.threadId));
  const overdue = mine.filter(isLate);
  const notLate = mine.filter((r) => !isLate(r));
  const doneTask = (cardId: string, taskId: string) => (live[cardId] ? toggleTask(cardId, taskId, true) : tasks.finish(cardId, taskId));
  const [waiting, setWaiting] = useState<number | null>(null);
  const { events, error: eventsError } = useTodayEvents();
  const replies = onBoard.filter((x) => x.card.newReply && !inView?.has(x.card.threadId));

  // Tickets opened today, under the open label, newest first: fetched again each
  // time a card is closed (opening one is what puts it here).
  const [opened, setOpened] = useState<RecentOpen[] | null>(() => cached<RecentOpen[]>(OPENED_KEY) ?? null);
  const [openedLoading, setOpenedLoading] = useState(true);
  useEffect(() => {
    // A card open: nothing to ask for until it closes. A fetch this cut short
    // mustn't leave the spinner going.
    if (openId) return setOpenedLoading(false);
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
  // Today's events, all of them on every board: the day's plan isn't one label's.
  const todayEvents = events ?? [];
  const span = (e: TodayEvent) => (e.allDay ? "All day" : e.end > e.start ? `${clock(e.start)}–${clock(e.end)}` : clock(e.start));

  return (
    <div className="divide-y divide-dashed divide-line-strong">
      {/* What needs you now: waiting for a reply, overdue, today's calendar, tasks, new replies, then opened today and WhatsApp chats (alike, and the least pressing). */}
      <div className="flex items-center gap-2 px-3 pt-3 pb-2">
        <h2 className="font-display text-xl leading-tight font-bold text-ink">Today</h2>
        {loading && <Spinner label="Catching up" />}
        {summaryHref && (
          <Link href={summaryHref} className="btn ml-auto md:hidden">
            Summary
          </Link>
        )}
      </div>
      {loading && opened === null && <Loading text="Loading today" />}
      <Section id="chase" title="Chase" count={chase.length} urgent hint="People to follow up: a date has come, a week has gone by, or their task is overdue">
        <ChaseList items={chase} onChase={onChase} onDone={doneTask} onOpen={onOpen} />
      </Section>
      <Section id="waiting" title="Waiting for a reply" count={waiting} hint="Emails you sent that nobody has answered yet">
        <WaitingForReplies compact className="" keep={(w) => inLensIds(w.labelIds) && !chasing.has(w.cardId ?? w.threadId)} onOpen={(id) => onOpen(id, "section:messages")} onCount={setWaiting} />
      </Section>
      <Section id="overdue" title="Overdue" count={overdue.length} urgent>
        <TaskRows rows={overdue} onDone={doneTask} onOpen={onOpen} />
      </Section>
      <Section id="calendar" keep title="Calendar" count={events ? todayEvents.length : null} hint="Today on your Google Calendar, and the app's own entries for today">
        {/* Always shown, so an empty day says so rather than looking missing. */}
        {eventsError ? (
          <p className="text-sm text-bad-ink">{eventsError}</p>
        ) : events === null ? (
          <p className="text-sm text-muted">Checking your calendar…</p>
        ) : (
          todayEvents.length === 0 && <p className="text-sm text-muted">Nothing on your calendar today.</p>
        )}
        <ul className="space-y-1.5">
          {todayEvents.map((e) => (
            <Line
              key={e.id}
              title={e.title}
              sub={e.about}
              right={span(e)}
              labelIds={e.labelIds}
              faded={!e.allDay && new Date(e.end > e.start ? e.end : e.start) < new Date()}
              onClick={() => (e.cardId ? onOpen(e.cardId, "section:files") : e.htmlLink && window.open(e.htmlLink, "_blank", "noopener"))}
            />
          ))}
        </ul>
      </Section>
      <Section id="tasks" keep title="Tasks" count={notLate.length}>
        <TaskList rows={notLate} labelName={labelName} onCreate={onCreateTask} onDone={doneTask} onOpen={onOpen} />
      </Section>
      <Section id="theirs" title="With others" count={theirs.length} hint="Tasks other people are doing. They move to Chase when overdue">
        <TaskRows rows={theirs} onDone={doneTask} onOpen={onOpen} />
      </Section>
      <Section id="replies" keep={!inView} title="New replies" count={replies.length} hint="Cards in a list under this label with a reply you haven't opened yet">
        <CardRows rows={replies.map(({ card, status }) => ({ card, right: status }))} onOpen={(id) => onOpen(id, "section:messages")} empty="No new replies on these cards." />
      </Section>
      <Section id="opened" title="Opened today" count={openedToday.length} hint="Tickets you've opened today, under this label">
        <ul className="space-y-1.5">
          {openedToday.map((r) => (
            <Line
              key={r.threadId}
              title={live[r.threadId]?.title ?? r.title}
              sub={senderName(r.from)}
              right={clock(r.at)}
              labelIds={live[r.threadId] ? cardLabelIds(live[r.threadId]) : r.labelIds}
              onClick={() => onOpen(r.threadId)}
            />
          ))}
        </ul>
      </Section>
      {chats}
    </div>
  );
}

// Today's calendar (the user's own midnight to midnight), fetched once a visit;
// last time's list shows meanwhile if it's still today's.
function useTodayEvents() {
  const day = new Date().toDateString();
  const [events, setEvents] = useState<TodayEvent[] | null>(() => {
    const c = cached<{ day: string; events: TodayEvent[] }>(EVENTS_KEY);
    return c?.day === day ? c.events : null;
  });
  const [error, setError] = useState("");
  useEffect(() => {
    let on = true;
    const t = setTimeout(() => {
      const from = new Date();
      from.setHours(0, 0, 0, 0);
      const to = new Date(from);
      to.setDate(to.getDate() + 1);
      void fetchTodayEvents(from.toISOString(), to.toISOString())
        .then((res) => {
          if (!on) return;
          if (res.error) return setError(res.error);
          setError("");
          remember(EVENTS_KEY, { day: from.toDateString(), events: res.events }, true);
          setEvents(res.events);
        })
        .catch(() => on && setError("Couldn't reach your calendar. Check your connection."));
    }, SIDE_DELAY_MS * 2);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, []);
  return { events, error };
}

function Section({
  id,
  title,
  count,
  urgent = false,
  hint,
  keep = false,
  children,
}: {
  id: string;
  title: string;
  count: number | null;
  urgent?: boolean; // the count shows in red
  hint?: string;
  keep?: boolean; // stays open when empty (there's something to type in)
  children: React.ReactNode;
}) {
  // Empty sections don't show at all (Tasks stays: there's something to type in).
  // Their contents stay mounted, hidden, for a part that counts itself.
  const [open, toggle] = useStoredFlag(`mte.side.${id}`, true);
  if (!keep && !count) return <div hidden>{children}</div>;
  return (
    <section aria-label={title} className={`px-3 ${open ? "py-2.5" : "py-1.5"}`}>
      <FoldHeader title={title} open={open} onToggle={toggle} hint={hint}>
        {count !== null &&
          (urgent ? (
            <span className="rounded-full bg-bad-bg px-2 py-0.5 text-[0.6875rem] font-bold text-bad-ink">{count}</span>
          ) : (
            <span className="text-xs font-semibold text-muted">{count}</span>
          ))}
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
        <Line key={card.threadId} title={card.title} sub={senderName((card.threads[0] ?? card).from)} right={right} labelIds={cardLabelIds(card)} onClick={() => onOpen(card.threadId)} />
      ))}
    </ul>
  );
}

function Line({
  title,
  sub,
  right,
  labelIds,
  faded = false,
  onClick,
}: {
  title: string;
  sub: string;
  right: string;
  labelIds: string[];
  faded?: boolean; // already over (an event earlier today)
  onClick: () => void;
}) {
  return (
    <li className={`list-row relative overflow-hidden ${faded ? "opacity-60" : ""}`}>
      <LabelEdge labelIds={labelIds} />
      <button onClick={onClick} className="flex w-full items-baseline gap-2 py-2 pr-3 pl-4 text-left">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm text-walnut">{title}</div>
          <div className="truncate text-xs text-muted">{sub}</div>
        </div>
        <span className="max-w-[45%] shrink-0 truncate text-xs text-muted">{right}</span>
      </button>
    </li>
  );
}

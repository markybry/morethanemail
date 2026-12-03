"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchRecentlyOpened, type RecentOpen } from "@/app/actions";
import type { BoardEmail } from "@/lib/types";
import { senderName, timeAgo } from "@/lib/format";
import { useStoredFlag } from "@/lib/stored";
import { cached, remember } from "@/lib/clientCache";
import type { Due } from "./DuePicker";
import { lateCount, SIDE_DELAY_MS, TaskList, useTaskRows, type OnBoard } from "./TaskList";
import { WaitingForReplies } from "./WaitingForReplies";
import { FoldHeader } from "./PanelToggle";

const RECENT_KEY = "recentlyOpened";

// Beside every view (a column of its own on phones), seen through the open
// label: triage first (on the lanes, where most of the reading happens), then
// tasks, new replies, sent mail waiting for an answer, cards
// stuck too long, and what was opened lately. Each part folds, and stays folded.
export function SidePanel({
  onBoard,
  live,
  gone,
  inLensIds,
  ageOf,
  toggleTask,
  onOpen,
  openId,
  labelName,
  onCreateTask,
  triage,
  triageList,
  chats,
  onAddToBoard,
  onFileWaiting,
  onTrashWaiting,
  firstLaneName,
}: {
  onBoard: OnBoard[]; // cards in a status, already filtered to the label
  live: Record<string, BoardEmail>; // everything the board has loaded
  gone: Set<string>; // deleted just now
  inLensIds: (labelIds: string[]) => boolean; // under the open label (always true for All)
  ageOf: (threadId: string) => { text: string; stale: boolean } | null;
  toggleTask: (cardId: string, taskId: string, done: boolean) => void;
  onOpen: (threadId: string) => void;
  openId: string | null; // the card open now, so "recently opened" keeps up
  labelName: string | null; // null on All
  onCreateTask: (title: string, due: Due) => Promise<unknown>;
  triage: { count: number; go: () => void } | null; // mail to triage, when it's out of sight
  triageList?: React.ReactNode; // the mail to triage itself, on the lanes
  chats?: React.ReactNode; // instant-message chats (WhatsApp), after triage
  onAddToBoard: (threadId: string) => void | Promise<void>;
  onFileWaiting: (threadId: string) => Promise<boolean>;
  onTrashWaiting: (threadId: string) => Promise<boolean>;
  firstLaneName: string;
}) {
  const tasks = useTaskRows(onBoard, live, gone, inLensIds);
  const late = lateCount(tasks.rows);
  const replies = onBoard.filter((x) => x.card.newReply);
  const stuck = onBoard.filter((x) => ageOf(x.card.threadId)?.stale);

  const [waiting, setWaiting] = useState<number | null>(null);
  const keepWaiting = useCallback((w: { labelIds: string[] }) => inLensIds(w.labelIds), [inLensIds]);

  // Fetched again each time a card is closed.
  const [recent, setRecent] = useState<RecentOpen[] | null>(() => cached<RecentOpen[]>(RECENT_KEY) ?? null);
  useEffect(() => {
    if (openId) return;
    let on = true;
    const t = setTimeout(() => {
      void fetchRecentlyOpened()
        .then((list) => {
          remember(RECENT_KEY, list, true);
          if (on) setRecent(list);
        })
        .catch(() => {});
    }, SIDE_DELAY_MS);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [openId]);
  const recentShown = (recent ?? []).filter((r) => !gone.has(r.threadId) && inLensIds(r.labelIds)).slice(0, 8);

  return (
    <div className="divide-y divide-dashed divide-line-strong">
      {triageList}
      {chats}
      {!triageList && triage && triage.count > 0 && (
        <div className="px-3 py-2">
          <button onClick={triage.go} className="btn">
            {triage.count} to triage ›
          </button>
        </div>
      )}
      <Section id="tasks" keep title="Tasks" count={tasks.rows.length} alert={late ? `${late} overdue` : undefined}>
        <TaskList
          rows={tasks.rows}
          labelName={labelName}
          onCreate={onCreateTask}
          onDone={(cardId, taskId) => (live[cardId] ? toggleTask(cardId, taskId, true) : tasks.finish(cardId, taskId))}
          onOpen={onOpen}
        />
      </Section>
      <Section id="replies" title="New replies" count={replies.length}>
        <CardRows rows={replies.map(({ card, status }) => ({ card, right: status }))} onOpen={onOpen} empty="No new replies on these cards." />
      </Section>
      <Section id="waiting" title="Waiting for a reply" count={waiting}>
        <WaitingForReplies
          compact
          className=""
          onCount={setWaiting}
          keep={keepWaiting}
          onOpen={onOpen}
          onAddToBoard={onAddToBoard}
          onFile={onFileWaiting}
          onTrash={onTrashWaiting}
          firstLaneName={firstLaneName}
        />
      </Section>
      <Section id="stuck" title="Stuck" count={stuck.length} hint="In a status that waits on others for a week or more">
        <CardRows rows={stuck.map(({ card }) => ({ card, right: ageOf(card.threadId)?.text ?? "" }))} onOpen={onOpen} empty="Nothing stuck." />
      </Section>
      <Section id="recent" title="Recently opened" count={recentShown.length}>
        {!recent && <p className="text-sm text-muted">…</p>}
        {recent && recentShown.length === 0 && <p className="text-sm text-muted">Emails you open show up here, on the board or not.</p>}
        <ul className="space-y-1.5">
          {recentShown.map((r) => (
            <Line key={r.threadId} title={r.title} from={r.from} right={timeAgo(r.at)} onClick={() => onOpen(r.threadId)} />
          ))}
        </ul>
      </Section>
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
  // Empty sections fold themselves; opening one then is just for now.
  const [stored, toggleStored] = useStoredFlag(`mte.side.${id}`, true);
  const [peek, setPeek] = useState(false);
  const empty = !keep && !count;
  const open = empty ? peek : stored;
  const toggle = empty ? () => setPeek(!peek) : toggleStored;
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
        <Line key={card.threadId} title={card.title} from={(card.threads[0] ?? card).from} right={right} onClick={() => onOpen(card.threadId)} />
      ))}
    </ul>
  );
}

function Line({ title, from, right, onClick }: { title: string; from: string; right: string; onClick: () => void }) {
  return (
    <li className="list-row">
      <button onClick={onClick} className="flex w-full items-baseline gap-2 px-3 py-2 text-left">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm text-walnut">{title}</div>
          <div className="truncate text-xs text-muted">{senderName(from)}</div>
        </div>
        <span className="max-w-[45%] shrink-0 truncate text-xs text-muted">{right}</span>
      </button>
    </li>
  );
}

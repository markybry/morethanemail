"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { LabelEdge } from "./LabelEdge";
import { updateTask } from "@/app/actions";
import { fetchOffBoardTaskCards } from "@/lib/reads";
import type { BoardEmail, TaskDTO } from "@/lib/types";
import { cardLabelIds } from "@/lib/cards";
import type { CardFocus } from "@/lib/cardFocus";
import { isOverdue } from "@/lib/format";
import { ME, ownerLabel } from "@/lib/owners";
import { cached, remember } from "@/lib/clientCache";
import { DuePicker, DueText, type Due } from "./DuePicker";

// The panel's own fetches wait a moment, so the board's mail is asked for first
// (calls to the server go one at a time).
export const SIDE_DELAY_MS = 400;
const OFF_KEY = "offBoardTasks";
const NO_DUE: Due = { dueDate: null, dueTime: false };

export type OnBoard = { card: BoardEmail; status: string };
export type TaskRow = { task: TaskDTO; card: BoardEmail; status?: string };

// Cards with open tasks that aren't in a status (tasks added here sit on a filed
// ticket; mail still to triage), seen through the open label. Those the board
// has loaded are used live; the rest come from the server.
function useOffBoardCards(
  onBoard: OnBoard[],
  live: Record<string, BoardEmail>,
  gone: Set<string>,
  inLensIds: (labelIds: string[]) => boolean,
) {
  const [all, setAll] = useState<BoardEmail[]>(() => cached<BoardEmail[]>(OFF_KEY) ?? []);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let on = true;
    const t = setTimeout(() => {
      void fetchOffBoardTaskCards()
        .then((cards) => {
          remember(OFF_KEY, cards, true);
          if (on) setAll(cards);
        })
        .catch(() => {})
        .finally(() => on && setLoading(false));
    }, SIDE_DELAY_MS);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, []);
  const cards = useMemo(() => {
    const placed = new Set(onBoard.map((x) => x.card.threadId));
    const known = new Map(all.map((c) => [c.threadId, c]));
    for (const c of Object.values(live)) if (known.has(c.threadId) || c.tasks.some((t) => !t.done)) known.set(c.threadId, c);
    return [...known.values()].filter(
      (c) => !placed.has(c.threadId) && !gone.has(c.threadId) && !c.done && !c.partOf && inLensIds(cardLabelIds(c)),
    );
  }, [all, onBoard, live, gone, inLensIds]);
  const finish = useCallback((cardId: string, taskId: string) => {
    const done = (v: boolean) =>
      setAll((prev) => prev.map((c) => (c.threadId === cardId ? { ...c, tasks: c.tasks.map((t) => (t.id === taskId ? { ...t, done: v } : t)) } : c)));
    done(true);
    void updateTask(taskId, { done: true }).catch(() => done(false));
  }, []);
  return { cards, finish, loading };
}

const byDue = (a: TaskRow, b: TaskRow) => (a.task.dueDate ?? "9999").localeCompare(b.task.dueDate ?? "9999");

// Every open task on the cards under the open label, in a status or not.
export function useTaskRows(
  onBoard: OnBoard[],
  live: Record<string, BoardEmail>,
  gone: Set<string>,
  inLensIds: (labelIds: string[]) => boolean,
) {
  const off = useOffBoardCards(onBoard, live, gone, inLensIds);
  const rows = useMemo<TaskRow[]>(
    () =>
      [
        ...onBoard.flatMap(({ card, status }) => card.tasks.filter((t) => !t.done).map((task) => ({ task, card, status }))),
        ...off.cards.flatMap((card) => card.tasks.filter((t) => !t.done).map((task) => ({ task, card }))),
      ].sort(byDue),
    [onBoard, off.cards],
  );
  return { rows, offBoard: off.cards, finish: off.finish, loading: off.loading };
}

export const isLate = (r: TaskRow) => !!r.task.dueDate && isOverdue(r.task.dueDate, r.task.dueTime);

// The tasks, grouped by when they're due. One added here gets a filed ticket of
// its own under the open label, which can be opened for notes or given a status.
export function TaskList({
  rows,
  labelName,
  onCreate,
  onDone,
  onOpen,
}: {
  rows: TaskRow[];
  labelName: string | null; // the open label (null on All)
  onCreate: (title: string, due: Due) => Promise<unknown>;
  onDone: (cardId: string, taskId: string) => void;
  onOpen: (threadId: string, focus?: CardFocus) => void;
}) {
  const [title, setTitle] = useState("");
  const [due, setDue] = useState<Due>(NO_DUE);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");

  const endOfToday = new Date();
  endOfToday.setHours(23, 59, 59, 999);
  const isToday = (r: TaskRow) => !!r.task.dueDate && new Date(r.task.dueDate) <= endOfToday;
  const groups = [
    { title: "Overdue", items: rows.filter(isLate), alert: true },
    { title: "Today", items: rows.filter((r) => isToday(r) && !isLate(r)) },
    { title: "Upcoming", items: rows.filter((r) => !!r.task.dueDate && !isToday(r)) },
    { title: "No due date", items: rows.filter((r) => !r.task.dueDate) },
  ].filter((g) => g.items.length);

  return (
    <div className="space-y-3">
      <form
        className="flex flex-wrap gap-1.5"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!title.trim() || adding) return;
          setAdding(true);
          setError("");
          try {
            await onCreate(title, due);
            setTitle("");
            setDue(NO_DUE);
          } catch {
            setError("Couldn't add that. Check your connection and try again.");
          } finally {
            setAdding(false);
          }
        }}
      >
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={labelName ? `Add a task under ${labelName.split("/").pop()}` : "Add a task"}
          aria-label="New task"
          className="field min-w-32 flex-1 rounded-xl px-2.5 py-1.5 text-sm"
        />
        <DuePicker value={due} onChange={setDue} variant="field" />
        <button disabled={adding} className="btn-press rounded-xl btn-add px-3 py-1.5 text-sm font-bold disabled:opacity-60">
          Add
        </button>
      </form>
      {error && <p className="text-sm text-bad-ink">{error}</p>}
      {groups.map((g) => (
        <section key={g.title}>
          <h3 className={`mb-1.5 text-xs font-semibold tracking-wide uppercase ${g.alert ? "text-terracotta" : "text-muted"}`}>
            {g.title} · {g.items.length}
          </h3>
          <ul className="space-y-1.5">
            {g.items.map((r, i) => (
              <TaskLine key={r.task.id} row={r} i={i} onDone={() => onDone(r.card.threadId, r.task.id)} onOpen={onOpen} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// Just the rows (Today's Overdue section).
export function TaskRows({ rows, onDone, onOpen }: { rows: TaskRow[]; onDone: (cardId: string, taskId: string) => void; onOpen: (threadId: string, focus?: CardFocus) => void }) {
  return (
    <ul className="space-y-1.5">
      {rows.map((r, i) => (
        <TaskLine key={r.task.id} row={r} i={i} onDone={() => onDone(r.card.threadId, r.task.id)} onOpen={onOpen} />
      ))}
    </ul>
  );
}

// A task under the title of the card it belongs to (unless the card is just that task).
function TaskLine({ row, i, onDone, onOpen }: { row: TaskRow; i: number; onDone: () => void; onOpen: (threadId: string, focus?: CardFocus) => void }) {
  const { task, card, status } = row;
  const where = [task.owner && task.owner !== ME ? ownerLabel(task.owner) : "", status ?? (card.hidden ? "Off board" : "")].filter(Boolean).join(" · ");
  return (
    <li className="list-row animate-rise relative flex items-center gap-2.5 overflow-hidden py-2 pr-3 pl-4" style={{ animationDelay: `${Math.min(i, 12) * 30}ms` }}>
      <LabelEdge labelIds={cardLabelIds(card)} />
      <input type="checkbox" checked={false} onChange={onDone} className="h-4 w-4 shrink-0 accent-moss" aria-label={`Done: ${task.title}`} />
      <button onClick={() => onOpen(card.threadId, `task:${task.id}`)} className="min-w-0 flex-1 text-left">
        {card.title !== task.title && (
          <div className="line-clamp-2 text-xs font-semibold break-words text-bark">{card.title || "(no subject)"}</div>
        )}
        <div className="text-sm break-words text-walnut">{task.title}</div>
        {task.notes && <div className="line-clamp-2 text-xs break-words text-muted">{task.notes}</div>}
        {where && <div className="truncate text-xs text-muted">{where}</div>}
      </button>
      <DueText dueDate={task.dueDate} dueTime={task.dueTime} className="shrink-0 text-xs" />
    </li>
  );
}

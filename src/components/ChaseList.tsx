"use client";

import { useState } from "react";
import type { ChaseItem } from "@/lib/chase";
import type { ChaseLog } from "@/lib/chaseSave";
import type { BoardEmail } from "@/lib/types";
import type { CardFocus } from "@/lib/cardFocus";
import { cardLabelIds } from "@/lib/cards";
import { dayOf, plusDays } from "@/lib/day";
import { shortDay } from "@/lib/format";
import { DueText } from "./DuePicker";
import { LabelEdge } from "./LabelEdge";

// Other people to follow up (see lib/chase), at the top of Today. Nothing here
// contacts anyone: it notes that you did, and when to ask again.
export function ChaseList({
  items,
  onChase,
  onDone,
  onOpen,
}: {
  items: ChaseItem[];
  onChase: (card: BoardEmail, log: ChaseLog) => void;
  onDone: (cardId: string, taskId: string) => void; // their task is done
  onOpen: (threadId: string, focus?: CardFocus) => void;
}) {
  return (
    <ul className="space-y-1.5">
      {items.map((x) => (
        <ChaseRow key={x.card.threadId} item={x} onChase={(log) => onChase(x.card, log)} onDone={(id) => onDone(x.card.threadId, id)} onOpen={onOpen} />
      ))}
    </ul>
  );
}

function ChaseRow({ item, onChase, onDone, onOpen }: { item: ChaseItem; onChase: (log: ChaseLog) => void; onDone: (taskId: string) => void; onOpen: (threadId: string, focus?: CardFocus) => void }) {
  const { card, who, reason, chased, tasks } = item;
  return (
    <li className="list-row relative overflow-hidden py-2 pr-3 pl-4">
      <LabelEdge labelIds={cardLabelIds(card)} />
      <button onClick={() => onOpen(card.threadId, item.why === "task" ? `task:${tasks[0].id}` : undefined)} className="block w-full text-left">
        <div className="text-sm font-semibold break-words text-walnut">{who || card.title}</div>
        {who && <div className="line-clamp-2 text-xs break-words text-bark">{card.title}</div>}
        <div className="text-xs text-muted">
          {reason}
          {chased && ` · last chased ${shortDay(chased)}`}
        </div>
      </button>
      {tasks.map((t) => (
        <label key={t.id} className="mt-1 flex items-start gap-2 text-xs text-ink">
          <input type="checkbox" checked={false} onChange={() => onDone(t.id)} className="mt-px h-3.5 w-3.5 shrink-0 accent-moss" aria-label={`Done: ${t.title}`} />
          <span className="min-w-0 flex-1 break-words">{t.title}</span>
          <DueText dueDate={t.dueDate} dueTime={t.dueTime} className="shrink-0" />
        </label>
      ))}
      <ChaseActions who={who} onChase={onChase} />
    </li>
  );
}

// They've been chased, put off to a day, or have answered.
export function ChaseActions({ who, onChase }: { who: string; onChase: (log: ChaseLog) => void }) {
  const [picking, setPicking] = useState(false);
  const today = dayOf(new Date());
  const later = (askAgain: string) => {
    setPicking(false);
    onChase({ outcome: "later", askAgain });
  };
  return (
    <>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        <button onClick={() => onChase({ outcome: "chased", who })} className="btn" title="You've chased them today: ask again in a week">
          Chased today
        </button>
        <button onClick={() => setPicking((v) => !v)} aria-expanded={picking} className="btn" title="Leave it until a day you pick">
          Ask again on…
        </button>
        <button onClick={() => onChase({ outcome: "replied", who })} className="btn" title="They've answered: the card is waiting on you now">
          They replied
        </button>
      </div>
      {picking && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {[
            { name: "Tomorrow", days: 1 },
            { name: "In 3 days", days: 3 },
            { name: "In 2 weeks", days: 14 },
          ].map((q) => (
            <button key={q.name} onClick={() => later(plusDays(today, q.days))} className="btn">
              {q.name}
            </button>
          ))}
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              const day = new FormData(e.currentTarget).get("day");
              if (typeof day === "string" && day) later(day);
            }}
          >
            <input type="date" name="day" required min={plusDays(today, 1)} aria-label="Ask again on" className="field rounded-lg px-2 py-0.5 text-xs text-bark" />
            <button className="btn">Set</button>
          </form>
        </div>
      )}
    </>
  );
}

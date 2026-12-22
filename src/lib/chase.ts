import type { BoardEmail, TaskDTO } from "./types";
import { AGENT, isMine, normaliseOwner } from "./owners";
import { plusDays } from "./day";

// Who to chase, worked out once for the Today panel and for agents (get_today),
// so both always say the same. No server code here: it runs in the browser too.
//
// A card is on the list when:
// - the day to ask again has come, or else the day it was waiting until has;
// - or it has waited a week on someone, with no day given;
// - or a task someone else is doing on it is overdue.
// A day to ask again keeps the whole card off the list until then.
// Cards waiting on "me" (or an agent) are the user's to do, not to chase.

export const CHASE_DAYS = 7;

export type ChaseItem = {
  card: BoardEmail;
  who: string; // who to chase; "" when the card only has a date
  why: "ask" | "until" | "quiet" | "task";
  reason: string; // in words, for a person or an agent
  since: string | null; // the day it has been waiting from (YYYY-MM-DD)
  chased: string | null; // the day they were last chased
  tasks: TaskDTO[]; // their overdue tasks
};

export type ChaseClock = {
  today: string; // YYYY-MM-DD where the user is
  now: Date;
  myName?: string | null;
};

const dayPart = (iso: string | null | undefined) => iso?.slice(0, 10) ?? null;
const dayText = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

export const taskLate = (t: TaskDTO, c: Pick<ChaseClock, "today" | "now">) =>
  !!t.dueDate && (t.dueTime ? new Date(t.dueDate) < c.now : t.dueDate.slice(0, 10) < c.today);

// Whose task it is: no owner means the user's own.
export const taskIsMine = (t: Pick<TaskDTO, "owner">, myName?: string | null) => !t.owner.trim() || isMine(t.owner, myName);
const isOthers = (owner: string, myName?: string | null) => !!owner.trim() && !isMine(owner, myName) && normaliseOwner(owner) !== AGENT;

export function chaseItem(card: BoardEmail, c: ChaseClock): ChaseItem | null {
  if (card.done || card.partOf) return null;
  const { waitingOn, waitingSince, waitingUntil, chasedAt, chaseAt } = card.brief;
  const ask = dayPart(chaseAt);
  if (ask && ask > c.today) return null;
  const onOther = isOthers(waitingOn, c.myName);
  const until = dayPart(waitingUntil);
  const since = dayPart(waitingSince);
  const tasks = card.tasks.filter((t) => !t.done && isOthers(t.owner, c.myName) && taskLate(t, c));

  let why: ChaseItem["why"] | null = null;
  let reason = "";
  // A date with nobody named still comes up; one waiting on the user doesn't.
  if (onOther || (!waitingOn.trim() && until)) {
    if (ask) {
      why = "ask";
      reason = ask === c.today ? "Ask again today" : `Ask again from ${dayText(ask)}`;
    } else if (until) {
      if (until <= c.today) {
        why = "until";
        reason = until === c.today ? "Waiting until today" : `Was waiting until ${dayText(until)}`;
      }
    } else if (since && plusDays(since, CHASE_DAYS) <= c.today) {
      why = "quiet";
      reason = `Waiting since ${dayText(since)}, no follow-up date`;
    }
  }
  if (!why && tasks.length) {
    why = "task";
    reason = `${tasks.length === 1 ? "Their task was" : "Their tasks were"} due ${dayText(tasks.map((t) => t.dueDate!.slice(0, 10)).sort()[0])}`;
  }
  if (!why) return null;
  const who = why === "task" ? [...new Set(tasks.map((t) => t.owner))].join(", ") : waitingOn;
  return { card, who, why, reason, since: onOther ? since : null, chased: dayPart(chasedAt), tasks };
}

// Longest overdue first.
export function chaseList(cards: BoardEmail[], c: ChaseClock): ChaseItem[] {
  const at = (x: ChaseItem) =>
    (x.why === "ask" ? dayPart(x.card.brief.chaseAt) : x.why === "until" ? dayPart(x.card.brief.waitingUntil) : x.why === "quiet" ? plusDays(x.since!, CHASE_DAYS) : dayPart(x.tasks[0].dueDate)) ?? "";
  const seen = new Set<string>();
  return cards
    .filter((e) => !seen.has(e.threadId) && !!seen.add(e.threadId))
    .flatMap((e) => chaseItem(e, c) ?? [])
    .sort((a, b) => at(a).localeCompare(at(b)));
}

import type { BoardEmail, TaskDTO } from "./types";
import { chaseItem, taskIsMine, taskLate, type ChaseClock } from "./chase";
import { plusDays } from "./day";
import { AGENT, isMine, normaliseOwner } from "./owners";

// Whose move a card is, worked out from what's on it (new replies, tasks, who
// it's waiting on), never from its list. The Cards view sorts by this, so there's
// nothing to drag. No server code: it runs in the browser and in tests.

export type CardState = "reply" | "chase" | "mine" | "none" | "theirs" | "later";
export const STATES: { id: CardState; name: string; hint: string }[] = [
  { id: "reply", name: "New", hint: "A reply, or a card from the Inbox, you haven't dealt with yet" },
  { id: "chase", name: "Chase", hint: "Someone to follow up: a date has come, a week has gone by, or their task is overdue" },
  { id: "mine", name: "My move", hint: "Something for you to do now, or within a week" },
  { id: "none", name: "No next step", hint: "No task, and nobody it's waiting on: add one, or finish it" },
  { id: "theirs", name: "Their move", hint: "Waiting on someone else. It moves to Chase when it's time" },
  { id: "later", name: "Later", hint: "Nothing to do until a date more than a week off" },
];
export const SOON_DAYS = 7; // a task of yours due within this is your move now

export type Placed = {
  card: BoardEmail;
  state: CardState;
  why: string; // in words, beside the state
  day: string; // what it's sorted by within its state: YYYY-MM-DD, "9999" for no date
  who: string; // whose move, for grouping by person: "me", a name, or ""
};

const NO_DAY = "9999";
const short = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const dueDay = (t: TaskDTO) => t.dueDate?.slice(0, 10) ?? NO_DAY;
const first = (tasks: TaskDTO[]) => [...tasks].sort((a, b) => dueDay(a).localeCompare(dueDay(b)))[0];

export function cardState(card: BoardEmail, c: ChaseClock): Placed {
  const { waitingOn, waitingUntil, chaseAt } = card.brief;
  const open = card.tasks.filter((t) => !t.done);
  const mine = open.filter((t) => taskIsMine(t, c.myName));
  const theirs = open.filter((t) => !taskIsMine(t, c.myName));
  const now = mine.filter((t) => !t.dueDate || dueDay(t) <= plusDays(c.today, SOON_DAYS));
  const onMe = isMine(waitingOn, c.myName);
  const onOther = !!waitingOn.trim() && !onMe;
  const place = (state: CardState, why: string, day: string, who: string): Placed => ({ card, state, why, day, who });

  if (card.newReply || card.fresh) return place("reply", card.newReply ? "New reply" : "New from the Inbox", card.date.slice(0, 10), "me");
  const chase = chaseItem(card, c);
  if (chase) return place("chase", chase.reason, chaseAt?.slice(0, 10) ?? waitingUntil?.slice(0, 10) ?? card.brief.waitingSince?.slice(0, 10) ?? NO_DAY, chase.who);
  // Something of the user's to do now comes before a wait: they can get on with it.
  if (now.length) {
    const t = first(now);
    const why = !t.dueDate ? "" : taskLate(t, c) ? `Overdue since ${short(dueDay(t))}` : dueDay(t) === c.today ? "Due today" : `Due ${short(dueDay(t))}`;
    return place("mine", why, dueDay(t), "me");
  }
  if (onMe) return place("mine", "Waiting on you", mine.length ? dueDay(first(mine)) : NO_DAY, "me");
  // The day it next comes up: to ask again, or what it's waiting until.
  const next = chaseAt?.slice(0, 10) ?? waitingUntil?.slice(0, 10);
  if (onOther || theirs.length) {
    const who = onOther ? waitingOn.trim() : first(theirs).owner;
    const day = next ?? (theirs.length ? dueDay(first(theirs)) : NO_DAY);
    return place("theirs", day === NO_DAY ? "" : `Follow up ${short(day)}`, day, normaliseOwner(who) === AGENT ? "Agent" : who);
  }
  const later = [...(next && next > c.today ? [next] : []), ...mine.map(dueDay)].sort()[0];
  if (later) return place("later", `From ${short(later)}`, later, "me");
  return place("none", "", NO_DAY, "");
}

const RANK = new Map(STATES.map((s, i) => [s.id, i]));
// Most pressing first: by state, then by date.
export const byPressing = (a: Placed, b: Placed) => RANK.get(a.state)! - RANK.get(b.state)! || a.day.localeCompare(b.day) || b.card.date.localeCompare(a.card.date);

// The label a card is grouped under: its most specific one (under the open
// label, when there is one). "" for none.
export function groupLabel(names: string[], under: string | null): string {
  const inside = under ? names.filter((n) => n.startsWith(`${under}/`)) : names;
  return [...inside].sort((a, b) => b.split("/").length - a.split("/").length || a.localeCompare(b))[0] ?? "";
}

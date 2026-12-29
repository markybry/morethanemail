import "server-only";
import { board, cardLabelIds, describeActivity, labelNames, listName, listOf } from "./cardOps";
import { cardPdfWriter, happenedOn } from "./cardExport";
import { chaseItem, taskIsMine, taskLate } from "./chase";
import { dayOf, HOME_ZONE } from "./day";
import { db } from "./db";
import { isLocalThread, senderName } from "./format";
import { isMine, ownerLabel } from "./owners";
import type { BoardEmail } from "./types";

// Everything on the board under one label, on a page: where each card stands,
// who owes what, the dates coming up and what has happened lately. For reading
// before a call. The notes that old "things to watch" were
// moved into (MOVED) are left out: this may be shown to others.

const TIMELINE = 60;
const MOVED = "brief_"; // how those notes' ids start (migration 0049)
const KINDS = ["ticket", "moved", "taskDone", "chased", "later", "replied"];

export type LabelSummary = {
  labelId: string;
  name: string;
  at: string;
  cards: { id: string; number: number | null; title: string; list: string; done: boolean; where: string; waitingOn: string; since: string | null; until: string | null; chase: string | null; next: string | null }[];
  owed: { who: string; items: { cardId: string; number: number | null; text: string; due: string | null; late: boolean }[] }[];
  dates: { at: string; time: boolean; text: string; cardId: string; number: number | null; late: boolean }[];
  timeline: { at: string; who: string; text: string; cardId: string; number: number | null }[];
};

export async function labelSummary(labelId: string, now = new Date()): Promise<LabelSummary | null> {
  const b = await board();
  const label = b.labels.find((l) => l.id === labelId);
  if (!label) return null;
  const clock = { today: dayOf(now, HOME_ZONE), now, myName: b.user.name };
  const under = (e: BoardEmail) => labelNames(b, cardLabelIds(e)).some((n) => n === label.name || n.startsWith(`${label.name}/`));
  const tickets = b.ticketIds.flatMap((t) => b.emails[t] ?? []).filter((e) => !e.hidden && !e.done && !e.partOf);
  const cards = [...b.lanes.flatMap((l) => l.threadIds.flatMap((t) => b.emails[t] ?? [])), ...tickets]
    .filter(under)
    .sort((x, y) => Number(x.done) - Number(y.done)); // finished ones last, otherwise in board order
  const open = cards.filter((e) => !e.done);

  const owed = new Map<string, LabelSummary["owed"][number]>();
  const owe = (who: string, item: LabelSummary["owed"][number]["items"][number]) => {
    const name = isMine(who, b.user.name) || !who.trim() ? "Me" : ownerLabel(who.trim());
    const key = name.toLowerCase();
    if (!owed.has(key)) owed.set(key, { who: name, items: [] });
    owed.get(key)!.items.push(item);
  };
  for (const e of open) {
    const base = { cardId: e.threadId, number: e.number };
    for (const t of e.tasks) if (!t.done) owe(taskIsMine(t, b.user.name) ? "me" : t.owner, { ...base, text: t.title, due: t.dueDate, late: taskLate(t, clock) });
    // Waiting on someone with no task of theirs to say what for: the card itself.
    const who = e.brief.waitingOn.trim();
    if (who && !e.tasks.some((t) => !t.done && (isMine(who, b.user.name) ? taskIsMine(t, b.user.name) : t.owner.toLowerCase() === who.toLowerCase())))
      owe(who, { ...base, text: e.title, due: e.brief.waitingUntil, late: false });
  }

  const rows = await db.email.findMany({ where: { userId: b.user.id, threadId: { in: cards.map((e) => e.threadId) } }, select: { id: true, threadId: true } });
  const cardOf = new Map(rows.map((r) => [r.id, cards.find((e) => e.threadId === r.threadId)!]));
  const ids = [...cardOf.keys()];
  const [acts, entries] = await Promise.all([
    db.activity.findMany({ where: { userId: b.user.id, emailId: { in: ids }, kind: { in: KINDS } }, orderBy: { createdAt: "desc" }, take: TIMELINE, select: { emailId: true, kind: true, detail: true, actor: true, createdAt: true } }),
    db.cardEntry.findMany({ where: { emailId: { in: ids }, kind: "dated", start: { gte: now } }, orderBy: { start: "asc" }, take: 50, select: { emailId: true, title: true, start: true } }),
  ]);

  const dates: LabelSummary["dates"] = [
    ...open.flatMap((e) => {
      const base = { cardId: e.threadId, number: e.number };
      return [
        ...e.tasks.flatMap((t) => (!t.done && t.dueDate ? [{ ...base, at: t.dueDate, time: t.dueTime, text: `${taskIsMine(t, b.user.name) ? "" : `${t.owner}: `}${t.title}`, late: taskLate(t, clock) }] : [])),
        ...(e.brief.waitingUntil && e.brief.waitingUntil.slice(0, 10) >= clock.today ? [{ ...base, at: e.brief.waitingUntil, time: false, text: `${e.title}: waiting until then${e.brief.waitingOn ? ` on ${e.brief.waitingOn}` : ""}`, late: false }] : []),
        ...e.events.flatMap((v) => (!v.cancelled && new Date(v.end) >= now ? [{ ...base, at: v.start, time: !v.allDay, text: v.title, late: false }] : [])),
      ];
    }),
    ...entries.map((x) => ({ cardId: cardOf.get(x.emailId)!.threadId, number: cardOf.get(x.emailId)!.number, at: x.start.toISOString(), time: false, text: x.title, late: false })),
  ].sort((x, y) => x.at.localeCompare(y.at));

  const timeline: LabelSummary["timeline"] = [
    ...acts.map((a) => ({ e: cardOf.get(a.emailId!)!, at: a.createdAt.toISOString(), who: a.actor || "You", text: describeActivity(a.kind, a.detail) })),
    ...cards.flatMap((e) => [
      ...e.threads.filter((t) => !isLocalThread(t.threadId)).map((t) => ({ e, at: t.date, who: senderName(t.from), text: `Email: ${t.subject}` })),
      ...e.notes.filter((n) => !n.superseded && !n.id.startsWith(MOVED)).map((n) => ({ e, at: n.createdAt, who: "Note", text: n.body })),
    ]),
  ]
    .sort((x, y) => y.at.localeCompare(x.at))
    .slice(0, TIMELINE)
    .map(({ e, ...r }) => ({ ...r, cardId: e.threadId, number: e.number }));

  return {
    labelId,
    name: label.name,
    at: now.toISOString(),
    cards: cards.map((e) => {
      const lane = listOf(b, e.threadId);
      return {
        id: e.threadId,
        number: e.number,
        title: e.title,
        list: lane ? listName(b.lanes, lane) : "Not in a list",
        done: e.done,
        where: e.summary,
        waitingOn: isMine(e.brief.waitingOn, b.user.name) ? "me" : e.brief.waitingOn,
        since: e.brief.waitingSince,
        until: e.brief.waitingUntil,
        chase: chaseItem(e, clock)?.reason ?? null,
        next: e.tasks.find((t) => !t.done)?.title ?? null,
      };
    }),
    // The user first, then whoever owes most.
    owed: [...owed.values()].sort((x, y) => Number(y.who === "Me") - Number(x.who === "Me") || y.items.length - x.items.length),
    dates,
    timeline,
  };
}

const num = (n: number | null) => (n !== null ? `#${n} ` : "");

export async function summaryPdf(s: LabelSummary): Promise<Uint8Array> {
  const w = await cardPdfWriter();
  const title = s.name.split("/").join(" › ");
  w.doc.setTitle(title);
  w.doc.setCreator("More Than Email");
  w.text(title, { size: 20, font: "bold", after: 4 });
  w.field("As of", happenedOn(s.at));
  w.heading("Where things stand");
  if (!s.cards.length) w.text("No cards on the board under this label.");
  for (const c of s.cards) {
    w.keep(50);
    w.text(`${num(c.number)}${c.title}`, { size: 11, font: "bold" });
    w.field("List", c.list, 12);
    w.field("Where it's at", c.where, 12);
    if (!c.done && c.waitingOn) w.field("Waiting on", `${c.waitingOn}${c.since ? `, since ${happenedOn(c.since, false)}` : ""}${c.until ? `, until ${happenedOn(c.until, false)}` : ""}`, 12);
    w.space(6);
  }
  if (s.owed.length) {
    w.heading("Who owes what");
    for (const o of s.owed) {
      w.text(o.who, { font: "bold" });
      o.items.forEach((i) => w.bullet(`${num(i.number)}${i.text}${i.due ? ` (${i.late ? "was due" : "by"} ${happenedOn(i.due, false)})` : ""}`, 6));
      w.space(4);
    }
  }
  if (s.dates.length) {
    w.heading("Dates");
    s.dates.forEach((d) => w.bullet(`${happenedOn(d.at, d.time)}${d.late ? " (overdue)" : ""}: ${num(d.number)}${d.text}`));
  }
  if (s.timeline.length) {
    w.heading("What's happened, newest first");
    s.timeline.forEach((t) => w.bullet(`${happenedOn(t.at)}  ${num(t.number)}${t.who}: ${t.text}`));
  }
  return w.finish(`${title}  ·  ${happenedOn(s.at, false)}`);
}

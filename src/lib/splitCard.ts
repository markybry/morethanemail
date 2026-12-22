import "server-only";
import { createTicket, setEmailLabels } from "@/app/actions";
import { changeFileList, changeTextList, readFiles, sameText } from "./briefOps";
import { boardEmailsFor } from "./board";
import { db } from "./db";
import { isLocalThread } from "./format";
import { relate, unrelate } from "./relations";
import type { BoardEmail } from "./types";

// Splitting a card: chosen tasks, notes, emails, chat messages, links and brief
// items move (not copied) to a new card or another one, and the two are related.

export type SplitPick = {
  tasks?: string[]; // ids
  notes?: string[];
  emails?: string[]; // thread ids
  chat?: string[]; // message ids
  links?: string[];
  decisions?: string[]; // brief items, by their text
  watch?: string[];
  files?: string[]; // by label or location
};
export type SplitTo = { cardId: string } | { title: string };
export type SplitUndo = { from: string; to: string; made: boolean; related: boolean; pick: SplitPick; positions: Record<string, number>; labels: Record<string, string[]> };
export type SplitResult = { card: BoardEmail; to: BoardEmail; made: boolean; laneId: string | null; undo: SplitUndo } | { error: string };

const KINDS = ["tasks", "notes", "emails", "chat", "links", "decisions", "watch", "files"] as const;
const NAMES: Record<(typeof KINDS)[number], [string, string]> = {
  tasks: ["task", "tasks"],
  notes: ["note", "notes"],
  emails: ["email", "emails"],
  chat: ["chat message", "chat messages"],
  links: ["link", "links"],
  decisions: ["decision", "decisions"],
  watch: ["thing to watch", "things to watch"],
  files: ["file", "files"],
};
export const splitWords = (p: SplitPick): string =>
  KINDS.flatMap((k) => (p[k]?.length ? [`${p[k]!.length} ${NAMES[k][p[k]!.length === 1 ? 0 : 1]}`] : [])).join(", ");

const cardRow = (userId: string, threadId: string) =>
  db.email.findFirst({ where: { userId, threadId, parentId: null }, include: { placements: { include: { lane: { select: { finished: true } } } } } });
type Row = NonNullable<Awaited<ReturnType<typeof cardRow>>>;

// What was picked, found on the card; or why it can't all move.
async function find(userId: string, from: Row, p: SplitPick) {
  const uniq = (l?: string[]) => [...new Set(l ?? [])];
  const [tasks, notes, emails, chat, links] = await Promise.all([
    db.task.findMany({ where: { id: { in: uniq(p.tasks) }, emailId: from.id }, select: { id: true, position: true } }),
    db.note.findMany({ where: { id: { in: uniq(p.notes) }, emailId: from.id }, select: { id: true } }),
    db.email.findMany({ where: { threadId: { in: uniq(p.emails) }, userId, parentId: from.id }, select: { id: true, threadId: true, labelIds: true } }),
    db.chatMessage.findMany({ where: { id: { in: uniq(p.chat) }, emailId: from.id }, select: { id: true } }),
    db.ticketLink.findMany({ where: { id: { in: uniq(p.links) }, emailId: from.id }, select: { id: true } }),
  ]);
  const text = (have: string[], want?: string[]) => have.filter((x) => want?.some((w) => sameText(w, x)));
  const files = readFiles(from.files).filter((f) => p.files?.some((w) => sameText(w, f.label) || sameText(w, f.location)));
  const found = { tasks, notes, emails, chat, links, decisions: text(from.decisions, p.decisions), watch: text(from.watch, p.watch), files };
  if (p.emails?.includes(from.threadId)) return { error: "The card's own email can't leave it. Split off the other things instead." };
  for (const k of KINDS) {
    const missing = uniq(p[k]).length - found[k].length;
    if (missing > 0) return { error: `${missing} of the ${NAMES[k][1]} picked ${missing === 1 ? "isn't" : "aren't"} on this card any more. Nothing was moved.` };
  }
  if (!KINDS.some((k) => found[k].length)) return { error: "Pick what to split off first." };
  return { found };
}
type Found = Extract<Awaited<ReturnType<typeof find>>, { found: unknown }>["found"];

// Moves it all at once, or none of it.
async function move(from: Row, to: Row, f: Found, positions?: Record<string, number>) {
  const ids = (l: { id: string }[]) => ({ id: { in: l.map((x) => x.id) } });
  const [last, events, there] = await Promise.all([
    db.task.aggregate({ where: { emailId: to.id }, _max: { position: true } }),
    db.cardEvent.findMany({ where: { emailId: from.id, taskId: { in: f.tasks.map((t) => t.id) } }, select: { id: true, eventId: true } }),
    db.cardEvent.findMany({ where: { emailId: to.id }, select: { eventId: true } }),
  ]);
  const after = (last._max.position ?? -1) + 1;
  const tasks = [...f.tasks].sort((a, b) => a.position - b.position);
  const labels = f.files.map((x) => x.location || x.label);
  await db.$transaction([
    ...tasks.map((t, i) => db.task.update({ where: { id: t.id }, data: { emailId: to.id, position: positions?.[t.id] ?? after + i } })),
    // A meeting's task takes its meeting along (unless that's on the other card already).
    db.cardEvent.updateMany({ where: ids(events.filter((e) => !there.some((x) => x.eventId === e.eventId))), data: { emailId: to.id } }),
    db.note.updateMany({ where: ids(f.notes), data: { emailId: to.id } }),
    db.email.updateMany({ where: ids(f.emails), data: { parentId: to.id } }),
    db.chatMessage.updateMany({ where: ids(f.chat), data: { emailId: to.id } }),
    db.ticketLink.updateMany({ where: ids(f.links), data: { emailId: to.id } }),
    // The brief's date stays: what it says about where things are hasn't been looked at again.
    db.email.update({ where: { id: from.id }, data: { decisions: changeTextList(from.decisions, { remove: f.decisions }), watch: changeTextList(from.watch, { remove: f.watch }), files: changeFileList(readFiles(from.files), { remove: labels }) } }),
    db.email.update({ where: { id: to.id }, data: { decisions: changeTextList(to.decisions, { add: f.decisions }), watch: changeTextList(to.watch, { add: f.watch }), files: changeFileList(readFiles(to.files), { add: f.files }) } }),
  ]);
}

const removeMade = (userId: string, threadId: string) => db.email.deleteMany({ where: { userId, threadId } });
async function both(userId: string, a: string, b: string) {
  const cards = await boardEmailsFor(userId, [], [a, b]);
  return [cards.find((c) => c.threadId === a)!, cards.find((c) => c.threadId === b)] as const;
}

export async function splitCard(userId: string, workspaceId: string, cardId: string, pick: SplitPick, dest: SplitTo, actor = ""): Promise<SplitResult> {
  const from = await cardRow(userId, cardId);
  if (!from) return { error: "That card no longer exists." };
  const got = await find(userId, from, pick);
  if ("error" in got) return { error: got.error! };
  const f = got.found;
  const mine = from.labelIds.filter((id) => id.startsWith("Label_"));

  const made = "title" in dest;
  // Beside this card in its list; off the board when this one is finished or not on it.
  const home = from.placements.find((p) => !p.archivedAt && !p.lane.finished);
  let toId: string;
  if (made) {
    if (!dest.title.trim()) return { error: "Give the new card a title." };
    toId = (await createTicket(workspaceId, dest.title, undefined, home ? { laneId: home.laneId } : {})).threadId;
    await db.email.updateMany({ where: { userId, threadId: toId }, data: { labelIds: mine } });
  } else toId = dest.cardId;
  const labels: Record<string, string[]> = {};
  try {
    const to = await cardRow(userId, toId);
    if (!to) throw new Error("The card to move them to no longer exists.");
    if (to.id === from.id) throw new Error("Pick a different card to move them to.");
    // An email joining another card gets that card's labels, as linking does.
    if (!made)
      for (const t of f.emails.filter((x) => !isLocalThread(x.threadId))) {
        const add = to.labelIds.filter((id) => id.startsWith("Label_") && !t.labelIds.includes(id));
        if (!add.length) continue;
        const res = await setEmailLabels(t.threadId, add, []);
        if (res.error) throw new Error(res.error);
        labels[t.threadId] = add;
      }
    await move(from, to, f);
    if (made && home)
      await db.$transaction([
        db.placement.updateMany({ where: { laneId: home.laneId, position: { gt: home.position } }, data: { position: { increment: 1 } } }),
        db.placement.update({ where: { emailId: to.id }, data: { position: home.position + 1 } }),
      ]);
    const [aId, bId] = from.id < to.id ? [from.id, to.id] : [to.id, from.id];
    const had = await db.cardRelation.findUnique({ where: { aId_bId: { aId, bId } }, select: { id: true } });
    if (!had) await relate(userId, cardId, toId, made ? `Split off from ${from.number ? `#${from.number}` : "this card"}` : "");
    const name = (r: Row) => (r.number ? `#${r.number} ` : "") + (r.title || r.subject);
    const kind = actor ? "mcp" : "split";
    await db.activity.createMany({
      data: [
        { userId, emailId: from.id, kind, actor, detail: `split off: ${splitWords(pick)}, to ${name(to)}`.slice(0, 200) },
        { userId, emailId: to.id, kind, actor, detail: `split in: ${splitWords(pick)}, from ${name(from)}`.slice(0, 200) },
      ],
    });
    const [card, target] = await both(userId, cardId, toId);
    const positions = Object.fromEntries(f.tasks.map((t) => [t.id, t.position]));
    return { card, to: target!, made, laneId: made ? (home?.laneId ?? null) : null, undo: { from: cardId, to: toId, made, related: !had, pick, positions, labels } };
  } catch (e) {
    // Nothing moved: the new card goes, and labels given in Gmail come back off.
    const moved = await db.email.findFirst({ where: { userId, threadId: toId }, select: { _count: { select: { tasks: true, notes: true, threads: true, links: true, chatMessages: true } } } });
    if (made && moved && !Object.values(moved._count).some(Boolean)) await removeMade(userId, toId);
    for (const [t, ids] of Object.entries(labels)) await setEmailLabels(t, [], ids).catch(() => {});
    return { error: e instanceof Error ? e.message : "Couldn't split it." };
  }
}

// Puts a split back: everything returns, and a card made for it goes if it's empty.
export async function undoSplit(userId: string, u: SplitUndo): Promise<{ card: BoardEmail; to?: BoardEmail; error?: undefined } | { error: string }> {
  const [from, to] = await Promise.all([cardRow(userId, u.from), cardRow(userId, u.to)]);
  if (!from || !to) return { error: "One of those cards no longer exists." };
  const got = await find(userId, to, u.pick);
  if ("error" in got) return { error: got.error! };
  await move(to, from, got.found, u.positions);
  for (const [t, ids] of Object.entries(u.labels ?? {})) if (u.pick.emails?.includes(t)) await setEmailLabels(t, [], ids);
  if (u.related) await unrelate(userId, u.from, u.to);
  await db.activity.deleteMany({ where: { userId, emailId: { in: [from.id, to.id] }, kind: "split", createdAt: { gte: new Date(Date.now() - 10 * 60_000) } } });
  if (u.made && isLocalThread(u.to)) {
    const left = await db.email.findUniqueOrThrow({
      where: { id: to.id },
      select: { snippet: true, summary: true, decisions: true, watch: true, files: true, _count: { select: { tasks: true, notes: true, threads: true, links: true, chatMessages: true, events: true, entries: true } } },
    });
    const empty = !left.snippet.trim() && !left.summary.trim() && !left.decisions.length && !left.watch.length && !readFiles(left.files).length && !Object.values(left._count).some(Boolean);
    if (empty) await removeMade(userId, u.to);
  }
  const [card, back] = await both(userId, u.from, u.to);
  return { card, to: back };
}

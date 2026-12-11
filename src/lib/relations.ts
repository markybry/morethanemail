import "server-only";
import { db } from "./db";
import { cardIdByNumber } from "./board";

// Related cards: two cards that bear on each other but stay apart. Each pair is
// kept once (the smaller row id first); either card lists the other.

export type Related = { id: string; number: number | null; title: string; state: string; list: string | null; whereItsAt: string; note: string };

// The card a thread id, "#42" or "42" stands for: its row (an email on a card
// stands for that card). Null when there's no such card.
async function cardRow(userId: string, ref: string): Promise<{ id: string; threadId: string } | null> {
  const threadId = (await cardIdByNumber(userId, ref)) ?? ref;
  const row = await db.email.findUnique({
    where: { userId_threadId: { userId, threadId } },
    select: { id: true, threadId: true, parent: { select: { id: true, threadId: true } } },
  });
  if (!row) return null;
  return row.parent ?? { id: row.id, threadId: row.threadId };
}

const pair = (x: string, y: string) => (x < y ? { aId: x, bId: y } : { aId: y, bId: x });

export async function relate(userId: string, a: string, b: string, note = ""): Promise<{ ok: true; a: string; b: string } | { error: string }> {
  const [x, y] = await Promise.all([cardRow(userId, a), cardRow(userId, b)]);
  if (!x) return { error: `No card ${a}.` };
  if (!y) return { error: `No card ${b}.` };
  if (x.id === y.id) return { error: "A card can't be related to itself." };
  const key = pair(x.id, y.id);
  await db.cardRelation.upsert({
    where: { aId_bId: key },
    create: { userId, ...key, note: note.trim().slice(0, 200) },
    update: note.trim() ? { note: note.trim().slice(0, 200) } : {},
  });
  return { ok: true, a: x.threadId, b: y.threadId };
}

export async function unrelate(userId: string, a: string, b: string): Promise<{ ok: true; removed: boolean } | { error: string }> {
  const [x, y] = await Promise.all([cardRow(userId, a), cardRow(userId, b)]);
  if (!x || !y) return { error: `No card ${!x ? a : b}.` };
  const res = await db.cardRelation.deleteMany({ where: { userId, ...pair(x.id, y.id) } });
  return { ok: true, removed: res.count > 0 };
}

// The cards related to one, with enough to know what each is about.
export async function relatedTo(userId: string, ref: string): Promise<Related[]> {
  const me = await cardRow(userId, ref);
  if (!me) return [];
  const card = {
    select: { threadId: true, number: true, title: true, subject: true, summary: true, hiddenAt: true, placements: { select: { archivedAt: true, lane: { select: { name: true, finished: true } } } } },
  } as const;
  const rows = await db.cardRelation.findMany({
    where: { userId, OR: [{ aId: me.id }, { bId: me.id }] },
    orderBy: { createdAt: "asc" },
    select: { note: true, aId: true, a: card, b: card },
  });
  return rows.map((r) => {
    const other = r.aId === me.id ? r.b : r.a;
    const p = other.placements[0];
    // As get_card says it: on the board, done, archived, or off it.
    const state = p
      ? p.archivedAt
        ? "archived (done, off the board)"
        : p.lane.finished
          ? "done (still on the board)"
          : "on the board"
      : other.hiddenAt
        ? "off the board (filed under its labels)"
        : "not on the board";
    return {
      id: other.threadId,
      number: other.number,
      title: other.title || other.subject,
      state,
      list: p && !p.archivedAt ? p.lane.name : null,
      whereItsAt: other.summary,
      note: r.note,
    };
  });
}

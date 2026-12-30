import "server-only";
import type { CardEvent, Email, Note, Task, TicketLink, User } from "@prisma/client";
import { db } from "./db";
import { DRAFT_ONLY, isLocalThread } from "./format";
import { getLabelName, INBOX, labelChain, type ThreadSummary } from "./mail";
import { BUILT_IN_TEMPLATES, parseTemplateLanes } from "./laneTemplates";
import { readFiles } from "./briefOps";
import type { BoardEmail, LaneCustom, LaneDTO, LaneTemplateDTO, Lens, TemplateLane, ThreadSnapshot, WorkspaceDTO } from "./types";

const threadFields = { threadId: true, title: true, summary: true, subject: true, from: true, snippet: true, date: true, lastSeenAt: true, labelIds: true } as const;

export const emailInclude = {
  notes: { orderBy: { createdAt: "desc" } },
  tasks: { orderBy: { position: "asc" } },
  links: { orderBy: { createdAt: "asc" } },
  events: { orderBy: { start: "asc" } },
  placements: { select: { workspaceId: true, archivedAt: true, fresh: true, lane: { select: { id: true, finished: true } } } },
  threads: { select: threadFields },
  parent: { select: { threadId: true } },
  // Notes are shown from notes themselves, so they're left out here.
  activity: { where: { kind: { not: "note" } }, orderBy: { createdAt: "desc" }, take: 5, select: { kind: true, detail: true, createdAt: true, actor: true } },
  chatMessages: { orderBy: { sentAt: "asc" }, take: 500, include: { chat: { select: { name: true } } } },
} as const;

type StoredThread = { threadId: string; title: string | null; summary: string; subject: string; from: string; snippet: string; date: Date; lastSeenAt: Date | null; labelIds: string[] };
type EmailWithMeta = Email & {
  notes: Note[];
  tasks: Task[];
  links: TicketLink[];
  events?: CardEvent[];
  placements?: { workspaceId: string; archivedAt?: Date | null; fresh?: boolean; lane: { id: string; finished: boolean } }[];
  threads?: StoredThread[];
  parent?: { threadId: string } | null;
  activity?: { kind: string; detail: string; createdAt: Date; actor?: string }[];
  chatMessages?: { id: string; chatId: string; sender: string; sentAt: Date; text: string; sortedAt: Date | null; chat: { name: string } }[];
};

export const eventDTO = (e: CardEvent) => ({
  id: e.id,
  eventId: e.eventId,
  title: e.title,
  start: e.start.toISOString(),
  end: e.end.toISOString(),
  allDay: e.allDay,
  htmlLink: e.htmlLink,
  cancelled: e.cancelled,
});

// Give a number (#42) to each card that hasn't one yet: on the board (now or
// before) or a ticket, the next in the user's own sequence, oldest first. One
// statement; two at once may pick the same numbers, and the loser is left for
// the next call (every board load makes one).
export async function numberCards(userId: string): Promise<void> {
  try {
    await db.$executeRaw`
      UPDATE "Email" e SET "number" = n.num
      FROM (
        SELECT x."id",
          (SELECT COALESCE(MAX(y."number"), 0) FROM "Email" y WHERE y."userId" = ${userId})
            + ROW_NUMBER() OVER (ORDER BY x."createdAt", x."id") AS num
        FROM "Email" x
        WHERE x."userId" = ${userId} AND x."number" IS NULL AND x."parentId" IS NULL
          AND (x."threadId" LIKE 'local:%' OR EXISTS (SELECT 1 FROM "Placement" p WHERE p."emailId" = x."id"))
      ) n
      WHERE e."id" = n."id"`;
  } catch (e) {
    console.error("numberCards failed", e);
  }
}

// A card by its number ("#42" or "42"): its threadId, or the card it is now
// part of. Null when there's no such number.
export async function cardIdByNumber(userId: string, ref: string): Promise<string | null> {
  const m = ref.trim().match(/^#?(\d{1,9})$/);
  if (!m) return null;
  const row = await db.email.findUnique({
    where: { userId_number: { userId, number: Number(m[1]) } },
    select: { threadId: true, parent: { select: { threadId: true } } },
  });
  return row ? (row.parent?.threadId ?? row.threadId) : null;
}

// A thread has a new reply when its latest message is newer than the one last opened.
const isNewer = (date: string, seen: Date | null | undefined) => !!seen && new Date(date).getTime() > seen.getTime() + 1000;

// Archived, and nothing newer has arrived on it since.
const isArchivedStill = (archivedAt: Date | null | undefined, newest: string) => !!archivedAt && new Date(newest).getTime() <= archivedAt.getTime();

// Combine what Gmail says now (if known) with what the app has stored.
export function toBoardEmail(stored: EmailWithMeta | undefined, live?: ThreadSummary): BoardEmail {
  const date = live?.date ?? stored!.date.toISOString();
  const first = {
    threadId: live?.threadId ?? stored!.threadId,
    subject: live?.subject ?? stored!.subject,
    from: live?.from ?? stored!.from,
    snippet: live?.snippet ?? stored!.snippet,
    date,
    newReply: isNewer(date, stored?.lastSeenAt),
    labelIds: live?.labelIds ?? stored?.labelIds ?? [],
  };
  const threads = [
    first,
    // A ticket linked into the card has no email to list: its notes and tasks are on the card.
    // Nor has a new email still in Drafts: the card shows it as a draft until it's sent.
    ...(stored?.threads ?? []).filter((t) => !isLocalThread(t.threadId) && !t.labelIds.includes(DRAFT_ONLY)).map((t) => ({
      threadId: t.threadId,
      subject: t.subject,
      from: t.from,
      snippet: t.snippet,
      date: t.date.toISOString(),
      newReply: isNewer(t.date.toISOString(), t.lastSeenAt),
      labelIds: t.labelIds,
    })),
  ].sort((a, b) => b.date.localeCompare(a.date));
  return {
    threadId: first.threadId,
    subject: first.subject,
    from: first.from,
    snippet: first.snippet,
    date,
    unread: live?.unread ?? stored?.unread ?? false,
    labelIds: first.labelIds,
    notes: stored?.notes.map((n) => ({ id: n.id, body: n.body, createdAt: n.createdAt.toISOString(), ...(n.superseded ? { superseded: true } : {}) })) ?? [],
    tasks:
      stored?.tasks.map((t) => ({ id: t.id, title: t.title, notes: t.notes, done: t.done, dueDate: t.dueDate?.toISOString() ?? null, dueTime: t.dueTime, owner: t.owner })) ?? [],
    links: stored?.links.map((l) => ({ id: l.id, url: l.url, title: l.title })) ?? [],
    events: stored?.events?.map(eventDTO) ?? [],
    messages:
      stored?.chatMessages?.map((m) => ({
        id: m.id,
        chatId: m.chatId,
        chat: m.chat.name,
        sender: m.sender,
        sentAt: m.sentAt.toISOString(),
        text: m.text,
        cardId: stored.threadId,
        cardTitle: stored.title || stored.subject,
        sorted: true,
      })) ?? [],
    newReply: threads.some((t) => t.newReply),
    local: isLocalThread(first.threadId),
    homeId: stored?.placements?.[0]?.workspaceId ?? null,
    number: stored?.number ?? null,
    title: stored?.title || first.subject,
    summary: stored?.summary ?? "",
    brief: {
      waitingOn: stored?.waitingOn ?? "",
      waitingSince: stored?.waitingSince?.toISOString() ?? null,
      waitingUntil: stored?.waitingUntil?.toISOString() ?? null,
      chasedAt: stored?.chasedAt?.toISOString() ?? null,
      chaseAt: stored?.chaseAt?.toISOString() ?? null,
      files: readFiles(stored?.files),
      updatedAt: stored?.briefUpdatedAt?.toISOString() ?? null,
      updatedBy: stored?.briefUpdatedBy ?? "",
    },
    threads,
    tickets: (stored?.threads ?? [])
      .filter((t) => isLocalThread(t.threadId))
      .map((t) => ({ threadId: t.threadId, title: t.title || t.subject, text: t.snippet || t.summary })),
    partOf: stored?.parent?.threadId ?? null,
    // Done: in a list marked finished, or archived off the board from any list,
    // until a newer message arrives (then it's back to sort, as a filed one is).
    done: !!stored?.placements?.some((p) => p.lane.finished || isArchivedStill(p.archivedAt, threads[0].date)),
    doneLaneId: stored?.placements?.find((p) => p.lane.finished || isArchivedStill(p.archivedAt, threads[0].date))?.lane.id ?? null,
    seenAt: stored?.lastSeenAt?.toISOString() ?? null,
    fresh: !!stored?.placements?.some((p) => p.fresh && !p.archivedAt),
    hidden: !!stored?.hiddenAt && new Date(threads[0].date).getTime() <= stored.hiddenAt.getTime(),
    activity: stored?.activity?.map((a) => ({ kind: a.kind, detail: a.detail, at: a.createdAt.toISOString(), ...(a.actor ? { actor: a.actor } : {}) })) ?? [],
  };
}

// Cards for Gmail threads (with what Gmail says now), plus any other cards by
// threadId from what's stored (tickets with no email, for example).
export async function boardEmailsFor(userId: string, live: ThreadSummary[], storedOnly: string[] = []): Promise<BoardEmail[]> {
  const ids = [...live.map((t) => t.threadId), ...storedOnly];
  const stored = await db.email.findMany({ where: { userId, threadId: { in: ids } }, include: emailInclude });
  const byThread = new Map(stored.map((e) => [e.threadId, e]));
  const out = live.map((t) => toBoardEmail(byThread.get(t.threadId), t));
  for (const id of storedOnly) {
    const s = byThread.get(id);
    if (s && !live.some((t) => t.threadId === id)) out.push(toBoardEmail(s));
  }
  return out;
}

// The card a thread belongs to: itself, or the card it was added to.
export async function cardThreadIdOf(userId: string, threadId: string): Promise<string> {
  const row = await db.email.findUnique({
    where: { userId_threadId: { userId, threadId } },
    select: { parent: { select: { threadId: true } } },
  });
  return row?.parent?.threadId ?? threadId;
}

export const snapshotData = (t: ThreadSnapshot) => ({
  subject: t.subject,
  from: t.from,
  snippet: t.snippet,
  date: new Date(t.date),
  ...(t.labelIds ? { labelIds: t.labelIds } : {}),
});

// Find or create the Email record for a thread the user is acting on. A new
// record counts as seen up to its latest message, so later replies show as new.
export function upsertEmail(userId: string, t: ThreadSnapshot) {
  return db.email.upsert({
    where: { userId_threadId: { userId, threadId: t.threadId } },
    create: { userId, threadId: t.threadId, ...snapshotData(t), lastSeenAt: new Date(t.date) },
    update: snapshotData(t),
  });
}

// The built-in templates, copied in once as the user's own (to edit in Settings),
// the first one starred as the default. Safe to call on every load.
export async function ensureTemplates(user: User) {
  if (user.templatesSeeded) return;
  const claimed = await db.user.updateMany({ where: { id: user.id, templatesSeeded: false }, data: { templatesSeeded: true } });
  if (claimed.count === 0) return; // another request did it
  const made = await db.$transaction(
    BUILT_IN_TEMPLATES.map((t, i) =>
      db.laneTemplate.create({ data: { userId: user.id, name: t.name, lanes: t.lanes, position: i - BUILT_IN_TEMPLATES.length } }),
    ),
  );
  // Saved ones (position 0) stay after the built-in ones.
  if (!user.defaultTemplateId) await db.user.update({ where: { id: user.id }, data: { defaultTemplateId: made[0].id } });
  user.templatesSeeded = true;
}

// The lists a new board starts with: the default template's (Settings), else the first.
export async function defaultLanes(user: User): Promise<TemplateLane[]> {
  await ensureTemplates(user);
  const fresh = await db.user.findUnique({ where: { id: user.id }, select: { defaultTemplateId: true } });
  const t =
    (fresh?.defaultTemplateId && (await db.laneTemplate.findFirst({ where: { id: fresh.defaultTemplateId, userId: user.id } }))) ||
    (await db.laneTemplate.findFirst({ where: { userId: user.id }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] }));
  const lanes = t ? parseTemplateLanes(t.lanes) : [];
  return lanes.length ? lanes : BUILT_IN_TEMPLATES[0].lanes;
}

// The main workflow (stored as the Inbox workspace), with the default lists the
// first time it is opened. None is special: each can be renamed, archived or
// deleted, and nothing moves cards between them by itself.
export async function ensureMainWorkflow(user: User) {
  const ws = await db.workspace.upsert({
    where: { userId_labelId: { userId: user.id, labelId: INBOX } },
    create: { userId: user.id, labelId: INBOX, name: "Inbox" },
    update: {},
    include: { _count: { select: { lanes: true } } },
  });
  if (ws._count.lanes === 0) {
    const lanes = await defaultLanes(user);
    await db.lane.createMany({
      data: lanes.map((l, position) => ({ workspaceId: ws.id, position, name: l.name, reopenOnReply: l.reopenOnReply, finished: !!l.finished })),
    });
  }
  return ws;
}

// What opening a label shows: the workflow, seen through that label (Inbox shows
// it unfiltered). Nothing is created for the label. Null if there's no such label.
export async function resolveLabelView(
  user: User,
  labelId: string,
): Promise<{ workspaceId: string; lens: Lens | null; chain: Lens[] } | null> {
  const name = labelId === INBOX ? "Inbox" : await getLabelName(user, labelId);
  if (name === null) return null;
  const main = await ensureMainWorkflow(user);
  return { workspaceId: main.id, lens: labelId === INBOX ? null : { labelId, name }, chain: await labelChain(user, labelId) };
}

// Label boards that change the lists they inherit: renamed, hidden or reordered
// lists, and sections of their own. "Use on my board" changes All's lists only,
// so these may need putting right by hand.
export type CustomisedBoard = { labelId: string; renamed: { from: string; to: string }[]; hidden: string[]; reordered: boolean; sections: string[] };
export async function customisedBoards(user: User): Promise<CustomisedBoard[]> {
  const ws = await db.workspace.findUnique({ where: { userId_labelId: { userId: user.id, labelId: INBOX } }, select: { id: true } });
  if (!ws) return [];
  const [lanes, customs] = await Promise.all([
    db.lane.findMany({ where: { workspaceId: ws.id }, select: { id: true, name: true, labelId: true, parentId: true }, orderBy: { position: "asc" } }),
    db.laneCustom.findMany({ where: { workspaceId: ws.id } }),
  ]);
  const byId = new Map(lanes.map((l) => [l.id, l]));
  const out = new Map<string, CustomisedBoard>();
  const of = (labelId: string) => {
    if (!out.has(labelId)) out.set(labelId, { labelId, renamed: [], hidden: [], reordered: false, sections: [] });
    return out.get(labelId)!;
  };
  for (const c of customs) {
    const custom = parseLaneCustom(c.names, c.hidden, c.laneOrder);
    // Only what still points at a list (a deleted list's leftovers don't count).
    const renamed = Object.entries(custom.names).flatMap(([id, to]) => (byId.has(id) && byId.get(id)!.name !== to ? [{ from: byId.get(id)!.name, to }] : []));
    const hidden = Object.entries(custom.hidden).flatMap(([id, h]) => (h && byId.has(id) ? [byId.get(id)!.name] : []));
    // An order only counts when it differs from the lists' own (lanes come in position order).
    const ordered = custom.order.filter((id) => byId.has(id));
    const natural = lanes.map((l) => l.id).filter((id) => ordered.includes(id));
    const reordered = ordered.join() !== natural.join();
    if (renamed.length || hidden.length || reordered) Object.assign(of(c.labelId), { renamed, hidden, reordered });
  }
  for (const l of lanes) if (l.labelId && l.parentId) of(l.labelId).sections.push(`${byId.get(l.parentId)?.name ?? "?"} › ${l.name}`);
  return [...out.values()];
}

// The user's lane templates, in order (the built-in ones copied in the first time).
export async function loadLaneTemplates(user: User): Promise<LaneTemplateDTO[]> {
  await ensureTemplates(user);
  const saved = await db.laneTemplate.findMany({ where: { userId: user.id }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
  return saved.map((t) => ({ id: t.id, name: t.name, builtIn: false, lanes: parseTemplateLanes(t.lanes) }));
}

export const laneDTO = (
  l: { id: string; name: string; reopenOnReply: boolean; finished: boolean; labelId: string | null; parentId: string | null; role?: string | null },
  threadIds: string[] = [],
  since: Record<string, string> = {},
): LaneDTO => ({
  id: l.id,
  name: l.name,
  reopenOnReply: l.reopenOnReply,
  finished: l.finished,
  labelId: l.labelId,
  parentId: l.parentId,
  role: null, // no list is special any more (the stored role is left over from when some were)
  threadIds,
  since,
});

// Stored JSON, tidied: only strings for names and booleans for hidden.
export function parseLaneCustom(names: unknown, hidden: unknown, order: unknown): LaneCustom {
  const entries = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.entries(v as Record<string, unknown>) : []);
  return {
    names: Object.fromEntries(
      entries(names).flatMap(([k, v]) => (typeof v === "string" && v.trim() ? [[k, v.trim().slice(0, 80)] as const] : [])),
    ),
    hidden: Object.fromEntries(entries(hidden).flatMap(([k, v]) => (typeof v === "boolean" ? [[k, v] as const] : []))),
    order: Array.isArray(order) ? [...new Set(order.filter((x): x is string => typeof x === "string"))] : [],
  };
}

// The workspace's lanes plus the stored state of every email placed in them.
export async function loadWorkspace(
  userId: string,
  workspaceId: string,
  lens: Lens | null = null,
  chain: Lens[] = [],
): Promise<{ workspace: WorkspaceDTO; emails: Record<string, BoardEmail> }> {
  await numberCards(userId); // cards that came onto the board since get theirs
  const ws = await db.workspace.findFirstOrThrow({
    where: { id: workspaceId, userId },
    include: {
      laneCustoms: { where: { labelId: { in: chain.map((c) => c.labelId) } } },
      lanes: {
        orderBy: { position: "asc" },
        // Archived cards (cleared from a finished list) aren't shown, so their full
        // details aren't loaded: they pile up over the months.
        include: { placements: { where: { archivedAt: null }, orderBy: { position: "asc" }, include: { email: { include: emailInclude } } } },
      },
    },
  });
  // Cards stay on show until archived (from the list's menu); then they're only in the Inbox view.
  const lanes = ws.lanes.map((l) => ({ ...l, shown: l.placements }));
  const emails: Record<string, BoardEmail> = {};
  for (const l of lanes) for (const p of l.shown) emails[p.email.threadId] = toBoardEmail(p.email);
  // Tickets with no email: Gmail doesn't list them, so unplaced ones come from here.
  const tickets = await db.email.findMany({ where: { userId, workspaceId, parentId: null }, include: emailInclude, orderBy: { date: "desc" } });
  // Placed on this board (archived too): not an unplaced ticket.
  const placed = (t: (typeof tickets)[number]) => t.placements.some((p) => p.workspaceId === workspaceId);
  const ticketIds = tickets.filter((t) => !placed(t)).map((t) => t.threadId);
  for (const t of tickets) if (!placed(t) || emails[t.threadId]) emails[t.threadId] = toBoardEmail(t);
  return {
    workspace: {
      id: ws.id,
      labelId: ws.labelId,
      name: ws.name,
      lanes: lanes.map((l) =>
        laneDTO(
          l,
          l.shown.map((p) => p.email.threadId),
          Object.fromEntries(l.shown.map((p) => [p.email.threadId, p.movedAt.toISOString()])),
        ),
      ),
      chain,
      custom: Object.fromEntries(ws.laneCustoms.map((c) => [c.labelId, parseLaneCustom(c.names, c.hidden, c.laneOrder)])),
      ticketIds,
      lens,
    },
    emails,
  };
}

// Cards (with their emails) seen up to their latest message, and no longer New.
// By card row id, or by thread id (a thread stands for its card).
export async function markSeen(userId: string, by: { ids?: string[]; threadIds?: string[] }) {
  const rows = by.threadIds?.length
    ? await db.email.findMany({ where: { userId, threadId: { in: by.threadIds } }, select: { id: true, parentId: true } })
    : [];
  const cards = [...new Set([...(by.ids ?? []), ...rows.map((r) => r.parentId ?? r.id)])];
  if (!cards.length) return;
  await db.$executeRaw`UPDATE "Email" SET "lastSeenAt" = "date" WHERE "userId" = ${userId} AND ("id" = ANY(${cards}) OR "parentId" = ANY(${cards}))`;
  await db.placement.updateMany({ where: { emailId: { in: cards }, fresh: true }, data: { fresh: false } });
}

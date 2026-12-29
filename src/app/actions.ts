"use server";

import { alike, keywords, stem } from "@/lib/words";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { exportToken, exportUrl } from "@/lib/cardExport";
import {
  createLabel,
  forgetLabels,
  getThread,
  isAssignableLabel,
  labelWithSubLabels,
  trashThread,
  listLabels,
  modifyThreadLabels,
  forgetUnread,
  moveLabelTo,
  deleteLabelTree,
  listThreads,
  listSearches,
  labelsSearch,
  fromSearches,
  topLabelGroups,
  type MailSearch,
  INBOX,
  mailErrorMessage,
  summarizeThreads,
  changedThreadsSince,
  listAwaitingReply,
  listStartedByMe,
  type MailLabel,
  type ThreadDetail,
} from "@/lib/mail";
import { readSendFrom, type SendFrom } from "@/lib/sendFrom";
import { requireUser } from "@/lib/session";
import { isThemeId } from "@/lib/themes";
import { senderKey } from "@/lib/senders";
import type { BoardEmail, CalendarEntryDTO, ChatDTO, ChatMessageDTO, CalendarEvent, CalendarMeetingDTO, EventDTO, FiledCard, LaneCustom, LaneDTO, LinkUndo, LaneTemplateDTO, LinkDTO, NoteDTO, TaskDTO, TemplateLane, ThreadSnapshot } from "@/lib/types";
import { parseTemplateLanes } from "@/lib/laneTemplates";
import { isEmptyCustom, withDescendants } from "@/lib/lanes";
import { cleanLabelName, isLocalThread, LOCAL_PREFIX, senderName } from "@/lib/format";
import { senderAddress } from "@/lib/cards";
import { saveBrief, type BriefPatch, type SavedBrief } from "@/lib/brief";
import { margoCases, readCaseUrl } from "@/lib/margo";
import { logChase, restoreChase, type ChaseLog, type ChaseState } from "@/lib/chaseSave";
import { AGENT, isMine, normaliseOwner } from "@/lib/owners";
import { createHash, randomUUID } from "crypto";
import { boardEmailsFor, customisedBoards, emailInclude, ensureMainWorkflow, ensureTemplates, type CustomisedBoard, eventDTO, laneDTO, numberCards, cardIdByNumber, parseLaneCustom, snapshotData, toBoardEmail, upsertEmail } from "@/lib/board";
import { calendarErrorMessage, createEvent, getEvent, listEvents, listEventsBetween } from "@/lib/calendar";

// ---------- ownership guards ----------

async function ownWorkspace(workspaceId: string) {
  const user = await requireUser();
  const workspace = await db.workspace.findFirst({ where: { id: workspaceId, userId: user.id } });
  if (!workspace) throw new Error("Workspace not found");
  return { user, workspace };
}

async function ownLane(laneId: string) {
  const user = await requireUser();
  const lane = await db.lane.findFirst({ where: { id: laneId, workspace: { userId: user.id } } });
  if (!lane) throw new Error("Lane not found");
  return { user, lane };
}

// Gmail's live metadata merged with the app's notes, tasks and "seen" state.
const withStoredMeta = (userId: string, live: Awaited<ReturnType<typeof summarizeThreads>>) => boardEmailsFor(userId, live);

// Board pages are cached in the browser's router; after a lane or placement
// change, drop that cache so going back to a board shows what was saved.
const revalidateBoards = () => revalidatePath("/l/[labelId]", "page");

// ---------- mail ----------

// more: for a first list, the searches Gmail has further mail for (see fetchMoreTriage).
type ListResult = { emails: BoardEmail[]; nextPageToken?: string; more?: MailSearch[]; error?: string };

// One page of a label's emails, its sub-labels' included; "ALL" for the Inbox
// plus everything labelled, newest first. Errors come back as readable text because production hides the
// message of anything thrown from a server action.
export async function fetchLabelEmails(
  labelId: string,
  opts: { primaryOnly?: boolean; query?: string; pageToken?: string } = {},
): Promise<ListResult> {
  const user = await requireUser();
  try {
    const labels = labelId === "ALL" ? undefined : await labelWithSubLabels(user, labelId);
    const res = await listThreads(user, {
      labels,
      // On All, a search covers all mail, labelled or not, so an old email (from
      // before the start date, say) can be found and dragged onto the board.
      inboxOrLabelled: labelId === "ALL" && !opts.query?.trim(),
      primaryOnly: opts.primaryOnly,
      query: opts.query,
      pageToken: opts.pageToken,
      // Ignored senders stay out of the Inbox column (a search still finds them).
      excludeFrom: labelId === "INBOX" && !opts.query?.trim() ? user.ignoredSenders : undefined,
    });
    return { emails: await withStoredMeta(user.id, res.threads), nextPageToken: res.nextPageToken };
  } catch (e) {
    console.error("fetchLabelEmails failed", e);
    return { emails: [], error: mailErrorMessage(e) };
  }
}

// Mail a Gmail filter labelled and kept out of the Inbox still needs sorting for
// a week, read or not (read on a phone first is still new to the board), until
// it's dealt with here. Threads with only the user's own messages stay out.
const UNSORTED_FILTERED = "newer_than:7d -from:me";
// Gmail's Social, Promotions and Forums tabs. Their mail stays out of triage
// unless it has one of the user's labels, is starred, or comes from a safe
// sender. Gmail's Important flag doesn't lift it. Updates mail comes in like
// Primary's: a start date (Settings) keeps old backlog out.
const NOT_OTHER_TABS = "-category:social -category:promotions -category:forums";
// The user's start date (Settings), as a search term: only mail from then on is
// still to sort. A thread with a message since then counts (a reply brings it).
const sinceStart = (user: { startDate: Date | null }) => (user.startDate ? ` after:${Math.floor(user.startDate.getTime() / 1000)}` : "");

// The All board's first list: the Inbox mail that matters. Unlabelled mail from
// Gmail's Primary tab, starred mail, each top-level label's mail (any tab), and
// safe senders' mail from the other tabs. Each label is asked for on its own, as
// All's rows are, so a busy label (PAL) can't crowd the others out of one shared
// page; asking for the whole Inbox let thousands of notifications push real mail
// out of sight.
export async function fetchInboxTriage(): Promise<ListResult> {
  const user = await requireUser();
  try {
    const ignore = user.ignoredSenders.map((a) => `-from:${a.replace(/[^\w.@+-]/g, "")}`).join(" ");
    // Safe senders, newest of the list first.
    const senders = [...user.allowedSenders].reverse().slice(0, 160);
    const groups = await topLabelGroups(user);
    const start = sinceStart(user);
    const { threads, more } = await listSearches(user, [
      { q: `-has:userlabels ${NOT_OTHER_TABS} ${ignore}${start}`.trim(), max: 30, labelIds: [INBOX] },
      { q: `is:starred -has:userlabels ${ignore}${start}`.trim(), max: 15, labelIds: [INBOX] },
      ...groups.map((labels) => ({ q: `${labelsSearch(labels)}${start}`, max: 25, labelIds: [INBOX] })),
      ...fromSearches(senders).map((s) => ({ q: `-category:primary ${s}${start}`, max: 15, labelIds: [INBOX] })),
      // Labelled by a Gmail filter that skips the Inbox: the last week's, read or not.
      { q: `-in:inbox has:userlabels ${UNSORTED_FILTERED}${start}`, max: 60 },
    ]);
    return { emails: await withStoredMeta(user.id, threads), more };
  } catch (e) {
    console.error("fetchInboxTriage failed", e);
    return { emails: [], error: mailErrorMessage(e) };
  }
}

// The next page of a first list: each search Gmail said had more, carried on
// from where it stopped. (The searches only ever read the user's own mail.)
export async function fetchMoreTriage(searches: MailSearch[]): Promise<ListResult> {
  const user = await requireUser();
  const ok = (s: MailSearch) =>
    typeof s?.q === "string" &&
    s.q.length <= 8000 &&
    Number.isInteger(s.max) &&
    s.max > 0 &&
    s.max <= 60 &&
    typeof s.pageToken === "string" &&
    s.pageToken.length <= 1000 &&
    (s.labelIds === undefined || (Array.isArray(s.labelIds) && s.labelIds.every((l) => l === INBOX)));
  const clean = (Array.isArray(searches) ? searches : []).slice(0, 40).filter(ok);
  if (!clean.length) return { emails: [], more: [] };
  try {
    const { threads, more } = await listSearches(
      user,
      clean.map((s) => ({ q: s.q, max: s.max, labelIds: s.labelIds, pageToken: s.pageToken })),
    );
    return { emails: await withStoredMeta(user.id, threads), more };
  } catch (e) {
    console.error("fetchMoreTriage failed", e);
    return { emails: [], error: mailErrorMessage(e) };
  }
}

// Mail that arrived between two times, for the Calendar: under a label (and its
// sub-labels), or for the Inbox everything received (sent mail and chats left
// out, ignored senders too). Gmail matches a thread when any of its messages
// falls in the range; the Calendar places each by its latest message.
export async function fetchEmailsBetween(
  labelId: string,
  from: string,
  to: string,
  pageToken?: string,
): Promise<ListResult> {
  const user = await requireUser();
  try {
    const start = Math.floor(new Date(from).getTime() / 1000);
    const end = Math.floor(new Date(to).getTime() / 1000);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return { emails: [], error: "That date range isn't valid." };
    const isInbox = labelId === "INBOX" || labelId === "ALL";
    const res = await listThreads(user, {
      labels: isInbox ? undefined : await labelWithSubLabels(user, labelId),
      query: `after:${start} before:${end}${isInbox ? " -in:sent -in:chats -in:drafts" : ""}`,
      excludeFrom: isInbox ? user.ignoredSenders : undefined,
      pageToken,
    });
    return { emails: await withStoredMeta(user.id, res.threads), nextPageToken: res.nextPageToken };
  } catch (e) {
    console.error("fetchEmailsBetween failed", e);
    return { emails: [], error: mailErrorMessage(e) };
  }
}

// New emails the user sent recently (conversations they started that aren't in
// the inbox), for the Inbox column. Threads already on another card are left out.
export async function fetchSentStarted(): Promise<{ emails: BoardEmail[]; error?: string }> {
  const user = await requireUser();
  try {
    const emails = await withStoredMeta(user.id, await listStartedByMe(user));
    // From the start date on only, as the rest of triage.
    const start = user.startDate?.getTime() ?? 0;
    return { emails: emails.filter((e) => !e.partOf && new Date(e.date).getTime() >= start) };
  } catch (e) {
    console.error("fetchSentStarted failed", e);
    return { emails: [], error: mailErrorMessage(e) };
  }
}

// Fresh Gmail state for cards already on the board (placed in lanes), and every
// thread on them, so new replies show even when a thread isn't on the first page
// of the label. A thread that was added to a card comes back as that card.
export async function refreshEmails(threadIds: string[]): Promise<{ emails: BoardEmail[]; error?: string }> {
  const user = await requireUser();
  if (threadIds.length === 0) return { emails: [] };
  try {
    await numberCards(user.id); // cards put on the board since get theirs
    const rows = await db.email.findMany({
      where: { userId: user.id, threadId: { in: threadIds } },
      select: { threadId: true, parent: { select: { threadId: true } } },
    });
    const parentOf = new Map(rows.map((r) => [r.threadId, r.parent?.threadId]));
    const cardIds = [...new Set(threadIds.map((t) => parentOf.get(t) ?? t))];
    const cards = await db.email.findMany({
      where: { userId: user.id, threadId: { in: cardIds } },
      select: { threadId: true, threads: { select: { threadId: true } } },
    });
    const all = [...new Set([...cardIds, ...cards.flatMap((c) => c.threads.map((t) => t.threadId))])].filter((t) => !isLocalThread(t));
    // Ask Gmail once what changed since the oldest stored version, then fetch
    // only those threads (and any never fetched). The rest come from the
    // database. If Gmail can't say (history too old), check them all.
    const versions = await db.email.findMany({
      where: { userId: user.id, threadId: { in: all }, historyId: { not: null } },
      select: { threadId: true, historyId: true },
    });
    const version = new Map(versions.map((r) => [r.threadId, r.historyId!]));
    let toFetch = all;
    let unchanged: string[] = [];
    let current: string | null = null;
    if (version.size) {
      const oldest = [...version.values()].reduce((a, b) => (BigInt(a) < BigInt(b) ? a : b));
      const delta = await changedThreadsSince(user, oldest);
      if (delta) {
        toFetch = all.filter((t) => !version.has(t) || delta.changed.has(t));
        const fetching = new Set(toFetch);
        unchanged = all.filter((t) => !fetching.has(t));
        current = delta.historyId;
      }
    }
    const live = toFetch.length ? await summarizeThreads(user, toFetch) : [];
    await Promise.all(
      live.map((t) =>
        db.email.updateMany({
          where: { userId: user.id, threadId: t.threadId },
          data: { ...snapshotData(t), labelIds: t.labelIds, unread: t.unread, historyId: t.historyId ?? null },
        }),
      ),
    );
    // A reply puts a thread back in Gmail's Inbox. One on a card in a list is
    // triaged already: out it goes again (the reply stays marked on the board).
    const backInInbox = live.filter((t) => t.labelIds.includes(INBOX)).map((t) => t.threadId);
    if (backInInbox.length) {
      const inList = { placements: { some: { archivedAt: null } } };
      const onBoard = await db.email.findMany({
        where: { userId: user.id, threadId: { in: backInInbox }, OR: [inList, { parent: inList }] },
        select: { threadId: true },
      });
      const out = await archiveFor(user, onBoard.map((r) => r.threadId)).catch((e) => {
        console.error("refresh: out of the Inbox failed", e);
        return {} as Record<string, string[]>;
      });
      for (const t of live) if (out[t.threadId]) t.labelIds = out[t.threadId];
    }
    // Answered by the user (their message is the latest): no longer a new reply.
    const mine = live.filter((t) => senderAddress(t.from) === user.email.toLowerCase()).map((t) => t.threadId);
    if (mine.length) await markSeen(user.id, { threadIds: mine });
    // Confirmed unchanged up to now: move their version on, so the next check starts from here.
    if (current && unchanged.length)
      await db.email.updateMany({ where: { userId: user.id, threadId: { in: unchanged } }, data: { historyId: current } });
    const same = new Set(unchanged);
    return {
      emails: await boardEmailsFor(
        user.id,
        live.filter((t) => cardIds.includes(t.threadId)),
        cardIds.filter((t) => isLocalThread(t) || same.has(t)),
      ),
    };
  } catch (e) {
    console.error("refreshEmails failed", e);
    return { emails: [], error: mailErrorMessage(e) };
  }
}

// Search all mail, for adding an older email to a card.
export async function searchMail(query: string): Promise<ListResult> {
  const user = await requireUser();
  if (!query.trim()) return { emails: [] };
  try {
    const res = await listThreads(user, { query: query.trim() });
    return { emails: await withStoredMeta(user.id, res.threads) };
  } catch (e) {
    console.error("searchMail failed", e);
    return { emails: [], error: mailErrorMessage(e) };
  }
}

// The search bar: all mail (Gmail's own search, so from:, subject:, has:attachment
// and the rest work), plus cards whose title, summary, notes or tasks match.
// A card number on its own ("#42" or "42") is looked up here and Gmail isn't
// asked at all (mailSkipped); a number no card has is searched as text.
export type CardHit = { threadId: string; number: number | null; title: string; from: string; date: string; local: boolean; where: string };
export async function searchEverything(
  query: string,
  pageToken?: string,
): Promise<{ emails: BoardEmail[]; cards: CardHit[]; nextPageToken?: string; mailSkipped?: boolean; error?: string }> {
  const user = await requireUser();
  const q = query.trim().slice(0, 500);
  if (!q) return { emails: [], cards: [] };
  const contains = { contains: q, mode: "insensitive" as const };
  const select = {
    threadId: true,
    number: true,
    title: true,
    subject: true,
    from: true,
    date: true,
    workspaceId: true,
    summary: true,
    notes: { where: { body: contains }, take: 1, select: { body: true } },
    tasks: { where: { title: contains }, take: 1, select: { title: true } },
  } as const;
  type Row = { threadId: string; number: number | null; title: string | null; subject: string; from: string; date: Date; workspaceId: string | null; summary: string; notes: { body: string }[]; tasks: { title: string }[] };
  const hit = (c: Row): CardHit => ({
    threadId: c.threadId,
    number: c.number,
    title: c.title || c.subject,
    from: c.from,
    date: c.date.toISOString(),
    local: c.workspaceId !== null,
    where: c.tasks[0] ? `Task: ${c.tasks[0].title}` : c.notes[0] ? `Note: ${c.notes[0].body}` : c.summary,
  });

  // "#42": the card with that number (or the card it's now part of), and nothing from Gmail.
  const byNumber = /^#?\d{1,9}$/.test(q) ? await cardIdByNumber(user.id, q) : null;
  if (byNumber) {
    if (pageToken) return { emails: [], cards: [], mailSkipped: true };
    const row = await db.email.findUnique({ where: { userId_threadId: { userId: user.id, threadId: byNumber } }, select });
    return { emails: [], cards: row ? [hit(row)] : [], mailSkipped: true };
  }

  // Cards first, from the database: they're there even if Gmail fails.
  const stored = pageToken
    ? []
    : await db.email.findMany({
        where: {
          userId: user.id,
          parentId: null,
          OR: [
            { title: contains },
            { subject: contains }, // a ticket's name, or the email's subject
            { summary: contains },
            { workspaceId: { not: null }, snippet: contains }, // a ticket's description
            { notes: { some: { body: contains } } },
            { tasks: { some: { title: contains } } },
          ],
        },
        orderBy: { date: "desc" },
        take: 20,
        select,
      });
  const cards = stored.map(hit);
  try {
    const res = await listThreads(user, { query: q, pageToken });
    return { emails: await withStoredMeta(user.id, res.threads), cards, nextPageToken: res.nextPageToken };
  } catch (e) {
    console.error("searchEverything failed", e);
    return { emails: [], cards, error: mailErrorMessage(e) };
  }
}

// The Refresh button: forget what the server keeps of Gmail (labels, unread
// counts), so the next load asks Gmail afresh.
export async function resyncMail() {
  const user = await requireUser();
  forgetLabels(user.id);
}

// `known`: the label ids the browser already has, so a server whose copy of the
// list is older (a label just made through another one) fetches it again.
export async function fetchLabels(known: string[] = [], fresh = false): Promise<{ labels: MailLabel[]; error?: string }> {
  const user = await requireUser();
  try {
    return { labels: await listLabels(user, known.filter((id) => typeof id === "string" && id.startsWith("Label_")).slice(0, 2000), fresh === true) };
  } catch (e) {
    console.error("fetchLabels failed", e);
    return { labels: [], error: mailErrorMessage(e) };
  }
}

// Opening a thread marks it as seen: a later message will show as a new reply.
export async function fetchThread(threadId: string): Promise<{ thread: ThreadDetail | null; error?: string }> {
  const user = await requireUser();
  if (isLocalThread(threadId)) return { thread: null };
  try {
    const thread = await getThread(user, threadId);
    const last = thread?.messages[thread.messages.length - 1];
    if (thread && last) {
      const snippet = (last.text ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
      const snap = { threadId, subject: thread.subject, from: last.from, snippet, date: last.date };
      await db.email.upsert({
        where: { userId_threadId: { userId: user.id, threadId } },
        create: { userId: user.id, threadId, ...snapshotData(snap), lastSeenAt: new Date(last.date), openedAt: new Date() },
        // Reading isn't dealing with it: a new reply stays marked until the card is
        // moved, acknowledged, or answered (the user's own message is the latest).
        update: {
          from: last.from,
          date: new Date(last.date),
          openedAt: new Date(),
          ...(senderAddress(last.from) === user.email.toLowerCase() ? { lastSeenAt: new Date(last.date) } : {}),
        },
      });
    }
    return { thread };
  } catch (e) {
    console.error("fetchThread failed", e);
    return { thread: null, error: mailErrorMessage(e) };
  }
}

// Read in the app: read in Gmail too, so its unread count and the app's agree.
// Only when the user opens it on a page (Claude reading over MCP leaves it).
export async function markThreadRead(threadId: string): Promise<{ error?: string }> {
  const user = await requireUser();
  if (isLocalThread(threadId)) return {};
  try {
    await modifyThreadLabels(user, threadId, [], ["UNREAD"]);
    await db.email.updateMany({ where: { userId: user.id, threadId }, data: { unread: false } });
    forgetUnread(user.id);
    return {};
  } catch (e) {
    console.error("markThreadRead failed", e);
    return { error: mailErrorMessage(e) };
  }
}

// ---------- labels ----------

// Giving mail one of your labels organises it, so it leaves Gmail's inbox too
// (unless the inbox itself is what's being added).
const andArchive = (add: string[], remove: string[]) =>
  add.some((l) => l.startsWith("Label_")) && !add.includes("INBOX") && !remove.includes("INBOX") ? [...remove, "INBOX"] : remove;

// Apply or remove Gmail labels on an email. Its status stays as it is: labels
// say what a card is about, statuses say where it's up to.
export async function setEmailLabels(
  threadId: string,
  add: string[],
  remove: string[],
): Promise<{ labelIds?: string[]; error?: string }> {
  const user = await requireUser();
  if (![...add, ...remove].every(isAssignableLabel)) return { error: "That label can't be changed here." };
  remove = andArchive(add, remove);
  if (isLocalThread(threadId)) {
    // A ticket with no email keeps its labels in the app only.
    const row = await db.email.findUnique({ where: { userId_threadId: { userId: user.id, threadId } } });
    if (!row) return { error: "That ticket no longer exists." };
    const labelIds = [...new Set([...row.labelIds.filter((l) => !remove.includes(l)), ...add.filter((l) => l !== "INBOX")])];
    await db.email.update({ where: { id: row.id }, data: { labelIds } });
    revalidateBoards();
    return { labelIds };
  }
  try {
    const labelIds = await modifyThreadLabels(user, threadId, add, remove);
    await db.email.updateMany({ where: { userId: user.id, threadId }, data: { labelIds } });
    revalidateBoards();
    return { labelIds };
  } catch (e) {
    console.error("setEmailLabels failed", e);
    return { error: mailErrorMessage(e) };
  }
}

// Reorganise labels: one dragged inside another (or to the top, "") in the sidebar.
export async function moveLabel(labelId: string, parentPath: string): Promise<{ error?: string }> {
  const user = await requireUser();
  try {
    const problem = await moveLabelTo(user, labelId, parentPath);
    if (problem) return { error: problem };
    revalidateBoards();
    revalidatePath("/", "layout");
    return {};
  } catch (e) {
    console.error("moveLabel failed", e);
    return { error: mailErrorMessage(e) };
  }
}

// Delete a label (and the labels under it) in Gmail. The mail stays; the app
// forgets the label too: off pins, cards with no email and chats.
export async function deleteLabel(labelId: string): Promise<{ error?: string; deleted?: string[] }> {
  const user = await requireUser();
  if (!labelId.startsWith("Label_")) return { error: "That label can't be deleted here." };
  try {
    const res = await deleteLabelTree(user, labelId);
    if (res.error || !res.ids) return { error: res.error ?? "Couldn't delete the label." };
    const gone = new Set(res.ids);
    const keep = (ids: string[]) => ids.filter((id) => !gone.has(id));
    await db.user.update({ where: { id: user.id }, data: { pinnedLabels: keep(user.pinnedLabels) } });
    const emails = await db.email.findMany({ where: { userId: user.id, labelIds: { hasSome: res.ids } }, select: { id: true, labelIds: true } });
    for (const e of emails) await db.email.update({ where: { id: e.id }, data: { labelIds: keep(e.labelIds) } });
    const chats = await db.chat.findMany({ where: { userId: user.id, labelIds: { hasSome: res.ids } }, select: { id: true, labelIds: true } });
    for (const c of chats) await db.chat.update({ where: { id: c.id }, data: { labelIds: keep(c.labelIds) } });
    revalidateBoards();
    revalidatePath("/", "layout");
    return { deleted: res.ids };
  } catch (e) {
    console.error("deleteLabel failed", e);
    return { error: mailErrorMessage(e) };
  }
}

// A new Gmail label. "Clients/JR" nests it under Clients.
export async function createWorkspace(name: string): Promise<{ label?: MailLabel; error?: string }> {
  const user = await requireUser();
  const clean = cleanLabelName(name);
  if (!clean) return { error: "Give the label a name." };
  try {
    return { label: await createLabel(user, clean) };
  } catch (e) {
    console.error("createWorkspace failed", e);
    return { error: mailErrorMessage(e) };
  }
}

// Create a Gmail label and apply it to an email.
export async function createLabelForEmail(
  threadId: string,
  name: string,
): Promise<{ label?: MailLabel; labelIds?: string[]; error?: string }> {
  const user = await requireUser();
  const clean = cleanLabelName(name);
  if (!clean) return { error: "Give the label a name." };
  if (isLocalThread(threadId)) return { error: "This ticket has no email, so it has no Gmail labels." };
  try {
    const label = await createLabel(user, clean);
    const labelIds = await modifyThreadLabels(user, threadId, [label.id], andArchive([label.id], []));
    await db.email.updateMany({ where: { userId: user.id, threadId }, data: { labelIds } });
    revalidateBoards();
    return { label, labelIds };
  } catch (e) {
    console.error("createLabelForEmail failed", e);
    return { error: mailErrorMessage(e) };
  }
}

// ---------- lanes ----------

// On All, or (with `under`) on a label's board: that label and its sub-labels get
// it, and it sits inside one of the statuses it inherits. It's done when that is.
// `under`: a status sitting in one of All's (a section of that column: Waiting ›
// Needs assessment). On All (labelId null) it's everywhere; on a label, there and
// on its sub-labels. It starts with the settings of the one it sits in.
export async function createLane(workspaceId: string, name: string, under?: { labelId: string | null; parentId: string }): Promise<LaneDTO> {
  await ownWorkspace(workspaceId);
  const parent = under ? await db.lane.findFirst({ where: { id: under.parentId, workspaceId } }) : null;
  if (under && (!parent || parent.parentId)) throw new Error("Lane not found");
  const count = await db.lane.count({ where: { workspaceId } });
  const lane = await db.lane.create({
    data: {
      workspaceId,
      name: name.trim() || "New lane",
      position: count,
      ...(under && parent
        ? { labelId: under.labelId, parentId: parent.id, finished: parent.finished, reopenOnReply: parent.reopenOnReply }
        : {}),
    },
  });
  revalidateBoards();
  return laneDTO(lane);
}

// What a label's board changes about the statuses it inherits; nothing at all
// puts it back to following the board above.
export async function saveLaneCustom(workspaceId: string, labelId: string, custom: LaneCustom) {
  await ownWorkspace(workspaceId);
  const ids = new Set((await db.lane.findMany({ where: { workspaceId }, select: { id: true } })).map((l) => l.id));
  const known = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([id]) => ids.has(id)));
  const raw = parseLaneCustom(custom.names, custom.hidden, custom.order);
  const clean = parseLaneCustom(known(raw.names), known(raw.hidden), raw.order.filter((id) => ids.has(id)));
  if (isEmptyCustom(clean)) await db.laneCustom.deleteMany({ where: { workspaceId, labelId } });
  else {
    const data = { names: clean.names, hidden: clean.hidden, laneOrder: clean.order };
    await db.laneCustom.upsert({
      where: { workspaceId_labelId: { workspaceId, labelId } },
      create: { workspaceId, labelId, ...data },
      update: data,
    });
  }
  revalidateBoards();
}

export async function renameLane(laneId: string, name: string) {
  await ownLane(laneId);
  await db.lane.update({ where: { id: laneId }, data: { name: name.trim() || "Untitled" } });
  revalidateBoards();
}

export async function setLaneReopenOnReply(laneId: string, reopenOnReply: boolean) {
  await ownLane(laneId);
  await db.lane.update({ where: { id: laneId }, data: { reopenOnReply } });
  revalidateBoards();
}

// A finished status: cards in it are done. They stay on show there until
// archived, then they're kept in Inbox. Gmail is left as it is.
export async function setLaneFinished(laneId: string, finished: boolean) {
  const { lane } = await ownLane(laneId);
  // One that sits in another is done when that is, so the boards agree.
  if (lane.parentId) return;
  const all = await db.lane.findMany({ where: { workspaceId: lane.workspaceId }, select: { id: true, parentId: true } });
  await db.lane.updateMany({ where: { id: { in: [...withDescendants(all, laneId)] } }, data: { finished } });
  revalidateBoards();
}

// Archive cards: off the board, kept in the Inbox view (Gmail is left alone).
// Any list's; none named means all of that list's.
export async function archiveDoneCards(laneId: string, threadIds?: string[]) {
  const { user } = await ownLane(laneId);
  await db.placement.updateMany({
    where: {
      laneId,
      archivedAt: null,
      ...(threadIds ? { email: { threadId: { in: threadIds }, userId: user.id } } : {}),
    },
    data: { archivedAt: new Date() },
  });
  revalidateBoards();
}

// Undo an archive: these cards back on the board, where they were.
export async function unarchiveCards(laneId: string, threadIds: string[]) {
  const { user } = await ownLane(laneId);
  await db.placement.updateMany({
    where: { laneId, archivedAt: { not: null }, email: { threadId: { in: threadIds }, userId: user.id } },
    data: { archivedAt: null },
  });
  revalidateBoards();
}

// Bring back what a list's last archive took off the board (the list and its
// sections): everything archived there within two minutes of the latest one.
// Returns how many came back.
export async function restoreLastArchive(laneIds: string[]): Promise<number> {
  if (!laneIds.length) return 0;
  for (const id of laneIds) await ownLane(id);
  const latest = await db.placement.findFirst({
    where: { laneId: { in: laneIds }, archivedAt: { not: null } },
    orderBy: { archivedAt: "desc" },
    select: { archivedAt: true },
  });
  if (!latest?.archivedAt) return 0;
  const { count } = await db.placement.updateMany({
    where: { laneId: { in: laneIds }, archivedAt: { gte: new Date(latest.archivedAt.getTime() - 120_000) } },
    data: { archivedAt: null },
  });
  revalidateBoards();
  return count;
}

// Archive threads in Gmail (take them out of the Inbox). Returns each thread's labels after.
export async function archiveThreads(threadIds: string[]): Promise<{ labelIds?: Record<string, string[]>; error?: string }> {
  const user = await requireUser();
  try {
    return { labelIds: await archiveFor(user, threadIds) };
  } catch (e) {
    console.error("archiveThreads failed", e);
    return { error: mailErrorMessage(e) };
  }
}

// Cards in a list are triaged: their emails don't stay in Gmail's Inbox. By
// card row id; every email on the card that's in the Inbox comes out.
async function outOfInbox(user: Awaited<ReturnType<typeof requireUser>>, cardIds: string[]) {
  const rows = await db.email.findMany({
    where: { userId: user.id, OR: [{ id: { in: cardIds } }, { parentId: { in: cardIds } }], labelIds: { has: INBOX } },
    select: { threadId: true },
  });
  return archiveFor(user, rows.map((r) => r.threadId));
}

async function archiveFor(user: Awaited<ReturnType<typeof requireUser>>, threadIds: string[]) {
  const out: Record<string, string[]> = {};
  for (const t of threadIds.filter((t) => !isLocalThread(t))) {
    const labelIds = await modifyThreadLabels(user, t, [], ["INBOX"]);
    await db.email.updateMany({ where: { userId: user.id, threadId: t }, data: { labelIds } });
    out[t] = labelIds;
  }
  return out;
}

// Deleting one of All's lanes sends its emails back to unsorted (their placements
// go with it), along with any lanes that sit in it. One a label added hands its
// cards, and any lanes in it, to the lane it sits in.
export async function deleteLane(laneId: string) {
  const { lane } = await ownLane(laneId);
  await db.$transaction([
    ...(lane.parentId
      ? [
          db.placement.updateMany({ where: { laneId }, data: { laneId: lane.parentId } }),
          db.lane.updateMany({ where: { parentId: laneId }, data: { parentId: lane.parentId } }),
        ]
      : []),
    db.lane.delete({ where: { id: laneId } }),
  ]);
  revalidateBoards();
}

export async function reorderLanes(workspaceId: string, laneIds: string[]) {
  await ownWorkspace(workspaceId);
  await db.$transaction(
    laneIds.map((id, position) => db.lane.updateMany({ where: { id, workspaceId }, data: { position } })),
  );
  revalidateBoards();
}

// ---------- tickets with no email ----------

// labelId: the label being looked through, so the ticket shows in that view.
// A card with no email, made from one of the board's views: in a status (Lanes),
// with a next action due on a day (Calendar), or filed as information (File).
// labelId: the label being looked through, so the card shows in that view.
export async function createTicket(
  workspaceId: string,
  title: string,
  labelId?: string,
  opts: { laneId?: string; dueDate?: string | null; dueTime?: boolean; filed?: boolean; task?: boolean } = {},
): Promise<BoardEmail> {
  const { user } = await ownWorkspace(workspaceId);
  const name = title.trim().slice(0, 200) || "Untitled ticket";
  const now = new Date();
  const lane = opts.laneId ? await db.lane.findFirst({ where: { id: opts.laneId, workspaceId }, select: { id: true } }) : null;
  const last = lane ? await db.placement.aggregate({ where: { laneId: lane.id }, _max: { position: true } }) : null;
  const ticket = await db.email.create({
    data: {
      userId: user.id,
      workspaceId,
      threadId: `${LOCAL_PREFIX}${randomUUID()}`,
      subject: name,
      from: user.name ?? user.email,
      snippet: "",
      date: now,
      labelIds: labelId && isAssignableLabel(labelId) && labelId !== "INBOX" ? [labelId] : [],
      hiddenAt: opts.filed ? now : null,
      // A due date, or `task` (a task added from the Tasks tab), makes the title its next action.
      ...(opts.dueDate || opts.task
        ? {
            tasks: {
              create: {
                userId: user.id,
                title: name,
                dueDate: opts.dueDate ? new Date(opts.dueDate) : null,
                dueTime: !!opts.dueDate && !!opts.dueTime,
                position: 0,
              },
            },
          }
        : {}),
      ...(lane ? { placements: { create: { workspaceId, laneId: lane.id, position: (last?._max.position ?? -1) + 1 } } } : {}),
    },
    include: emailInclude,
  });
  await db.activity.create({ data: { userId: user.id, workspaceId, emailId: ticket.id, kind: "ticket" } });
  await numberCards(user.id);
  const { number } = await db.email.findUniqueOrThrow({ where: { id: ticket.id }, select: { number: true } });
  revalidateBoards();
  revalidateTaskPages();
  return { ...toBoardEmail(ticket), number };
}

// A link to download a card whole (its PDF and attachments, zipped): the same
// signed link export_card gives agents, lasting an hour.
export async function exportCardLink(cardId: string): Promise<{ url?: string; error?: string }> {
  const user = await requireUser();
  const row = await db.email.findUnique({ where: { userId_threadId: { userId: user.id, threadId: cardId } }, select: { id: true } });
  if (!row) return { error: "That card isn't saved yet: put it in a list first." };
  return { url: exportUrl(exportToken(user.id, cardId).token) };
}

// Title and description of a ticket with no email. Emails' own subjects come from Gmail.
export async function updateTicket(threadId: string, patch: { subject?: string; snippet?: string }) {
  const user = await requireUser();
  if (!isLocalThread(threadId)) throw new Error("Only tickets without an email can be edited");
  await db.email.updateMany({
    where: { userId: user.id, threadId },
    data: {
      ...(patch.subject !== undefined ? { subject: patch.subject.trim().slice(0, 200) || "Untitled ticket" } : {}),
      ...(patch.snippet !== undefined ? { snippet: patch.snippet.slice(0, 5000) } : {}),
    },
  });
  revalidateBoards();
  revalidatePath("/tasks");
}

export async function deleteTicket(threadId: string) {
  const user = await requireUser();
  if (!isLocalThread(threadId)) throw new Error("Only tickets without an email can be deleted");
  await db.email.deleteMany({ where: { userId: user.id, threadId } });
  revalidateBoards();
  revalidatePath("/tasks");
}

// ---------- cards with several threads ----------

const cardOf = async (userId: string, threadId: string) => (await boardEmailsFor(userId, [], [threadId]))[0];

// Add an email thread to a card. Its notes, tasks and links (and any threads it
// already held) move to the card, it leaves its own status, and it gets the
// card's labels in Gmail so the two stay together there too.
export async function addThreadToCard(cardThreadId: string, thread: ThreadSnapshot): Promise<{ card?: BoardEmail; error?: string }> {
  if (isLocalThread(thread.threadId)) return { error: "A ticket with no email can't be added to a card." };
  const { card, error } = await linkCards(cardThreadId, thread);
  return { card, error };
}

// Link one card into another: it disappears into it. As above, and a card with
// no email can go in too. What it said of its own (a summary, a ticket's title
// and description) is kept as a note. `undo` takes it apart again.
export async function linkCards(
  cardThreadId: string,
  thread: ThreadSnapshot,
): Promise<{ card?: BoardEmail; undo?: LinkUndo; error?: string }> {
  const user = await requireUser();
  if (thread.threadId === cardThreadId) return { error: "That's this card's own email." };
  const local = isLocalThread(thread.threadId);
  const card = await db.email.findUnique({
    where: { userId_threadId: { userId: user.id, threadId: cardThreadId } },
    include: { placements: true },
  });
  if (!card) return { error: "That card no longer exists." };
  if (card.parentId) return { error: "That email is part of another card." };
  try {
    const existing = await db.email.findUnique({ where: { userId_threadId: { userId: user.id, threadId: thread.threadId } } });
    if (local && !existing) return { error: "That card no longer exists." };
    if (existing?.parentId) return { error: "That email is part of another card." };
    const have = existing?.labelIds ?? thread.labelIds ?? [];
    const add = local ? [] : card.labelIds.filter((id) => id.startsWith("Label_") && !have.includes(id));
    const labelIds = add.length ? await modifyThreadLabels(user, thread.threadId, add, []) : undefined;
    const child = local ? existing! : await upsertEmail(user.id, { ...thread, ...(labelIds ? { labelIds } : {}) });
    // A ticket's labels are the app's own: dropped onto an email, they go onto that
    // email in Gmail too (out of the Inbox, as labelling does), or the board would
    // show a label Gmail doesn't have.
    const give = local && !isLocalThread(cardThreadId) ? child.labelIds.filter((id) => id.startsWith("Label_") && !card.labelIds.includes(id)) : [];
    const cardLeftInbox = give.length > 0 && card.labelIds.includes("INBOX");
    if (give.length) {
      const cardLabelIds = await modifyThreadLabels(user, cardThreadId, give, andArchive(give, []));
      await db.email.update({ where: { id: card.id }, data: { labelIds: cardLabelIds } });
    }

    const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
    const mine = { where: { emailId: child.id }, select: { id: true } };
    const [threads, notes, tasks, links, activity, childEvents, cardEvents, placement] = await Promise.all([
      db.email.findMany({ where: { parentId: child.id }, select: { id: true } }),
      db.note.findMany(mine),
      db.task.findMany(mine),
      db.ticketLink.findMany(mine),
      db.activity.findMany(mine),
      db.cardEvent.findMany({ where: { emailId: child.id }, select: { id: true, eventId: true } }),
      db.cardEvent.findMany({ where: { emailId: card.id }, select: { eventId: true } }),
      db.placement.findUnique({ where: { emailId: child.id } }),
    ]);
    const onCard = new Set(cardEvents.map((e) => e.eventId));
    const shared = childEvents.filter((e) => onCard.has(e.eventId));
    const events = childEvents.filter((e) => !onCard.has(e.eventId));
    const title = child.title || child.subject;
    const words = [child.summary.trim(), local ? child.snippet.trim() : ""].filter(Boolean).join("\n\n");
    const keep = local || words ? await db.note.create({ data: { emailId: card.id, body: `Linked card: ${title}${words ? `\n\n${words}` : ""}` } }) : null;
    const gavePlacement = !!placement && card.placements.length === 0;

    try {
      await db.$transaction([
        db.email.updateMany({ where: { parentId: child.id }, data: { parentId: card.id } }),
        db.email.update({ where: { id: child.id }, data: { parentId: card.id } }),
        db.note.updateMany({ where: { emailId: child.id }, data: { emailId: card.id } }),
        db.task.updateMany({ where: { emailId: child.id }, data: { emailId: card.id } }),
        db.ticketLink.updateMany({ where: { emailId: child.id }, data: { emailId: card.id } }),
        // An event linked to both stays once, on the card.
        db.cardEvent.deleteMany({ where: { id: { in: ids(shared) } } }),
        db.cardEvent.updateMany({ where: { emailId: child.id }, data: { emailId: card.id } }),
        db.activity.updateMany({ where: { emailId: child.id }, data: { emailId: card.id } }),
        // A card has one status: the card's own, or this one's if the card had none.
        ...(placement
          ? [
              gavePlacement
                ? db.placement.update({ where: { id: placement.id }, data: { emailId: card.id } })
                : db.placement.delete({ where: { id: placement.id } }),
            ]
          : []),
        db.activity.create({ data: { userId: user.id, emailId: card.id, kind: "thread", detail: title.slice(0, 120) } }),
      ]);
    } catch (e) {
      if (keep) await db.note.delete({ where: { id: keep.id } }).catch(() => {});
      throw e;
    }
    revalidateBoards();
    revalidateTaskPages();
    return {
      card: await cardOf(user.id, cardThreadId),
      undo: {
        card: cardThreadId,
        child: thread.threadId,
        threads: ids(threads),
        notes: ids(notes),
        tasks: ids(tasks),
        links: ids(links),
        events: ids(events),
        activity: ids(activity),
        sharedEvents: shared.map((e) => e.eventId),
        made: keep ? [keep.id] : [],
        labels: add,
        cardLabels: give,
        cardLeftInbox,
        placement: placement
          ? {
              workspaceId: placement.workspaceId,
              laneId: placement.laneId,
              position: placement.position,
              movedAt: placement.movedAt.toISOString(),
              archivedAt: placement.archivedAt?.toISOString() ?? null,
            }
          : null,
        gavePlacement,
      },
    };
  } catch (e) {
    console.error("linkCards failed", e);
    return { error: mailErrorMessage(e) };
  }
}

// Take apart a link made just now: everything goes back where it was.
export async function unlinkCards(u: LinkUndo): Promise<{ card?: BoardEmail; child?: BoardEmail; error?: string }> {
  const user = await requireUser();
  try {
    const [card, child] = await Promise.all(
      [u.card, u.child].map((threadId) => db.email.findUnique({ where: { userId_threadId: { userId: user.id, threadId } } })),
    );
    if (!card || !child || child.parentId !== card.id) return { error: "Those cards aren't linked any more." };
    const labelIds = u.labels.length ? await modifyThreadLabels(user, u.child, [], u.labels) : undefined;
    // What the card's email gained from a ticket goes back off it in Gmail (and into the Inbox, if it was there).
    const cardGave = Array.isArray(u.cardLabels) ? u.cardLabels.filter((id) => typeof id === "string" && id.startsWith("Label_")) : [];
    if (cardGave.length || u.cardLeftInbox) {
      const back = await modifyThreadLabels(user, u.card, u.cardLeftInbox ? ["INBOX"] : [], cardGave);
      await db.email.update({ where: { id: card.id }, data: { labelIds: back } });
    }
    const back = (ids: string[]) => ({ where: { id: { in: ids }, emailId: card.id }, data: { emailId: child.id } });
    const copies = await db.cardEvent.findMany({ where: { emailId: card.id, eventId: { in: u.sharedEvents } } });
    const lane = u.placement
      ? await db.lane.findFirst({ where: { id: u.placement.laneId, workspaceId: u.placement.workspaceId, workspace: { userId: user.id } } })
      : null;
    await db.$transaction([
      db.email.update({ where: { id: child.id }, data: { parentId: null, ...(labelIds ? { labelIds } : {}) } }),
      db.email.updateMany({ where: { id: { in: u.threads }, userId: user.id, parentId: card.id }, data: { parentId: child.id } }),
      db.note.updateMany(back(u.notes)),
      db.task.updateMany(back(u.tasks)),
      db.ticketLink.updateMany(back(u.links)),
      db.cardEvent.updateMany(back(u.events)),
      db.activity.updateMany(back(u.activity)),
      db.note.deleteMany({ where: { id: { in: u.made }, emailId: card.id } }),
      db.activity.deleteMany({ where: { emailId: card.id, kind: "thread", detail: (child.title || child.subject).slice(0, 120) } }),
      db.cardEvent.createMany({
        data: copies.map((e) => ({ emailId: child.id, eventId: e.eventId, title: e.title, start: e.start, end: e.end, allDay: e.allDay, htmlLink: e.htmlLink, cancelled: e.cancelled })),
        skipDuplicates: true,
      }),
      ...(u.gavePlacement ? [db.placement.deleteMany({ where: { emailId: card.id } })] : []),
      ...(lane && u.placement
        ? [
            db.placement.create({
              data: {
                workspaceId: lane.workspaceId,
                laneId: lane.id,
                emailId: child.id,
                position: u.placement.position,
                movedAt: new Date(u.placement.movedAt),
                archivedAt: u.placement.archivedAt ? new Date(u.placement.archivedAt) : null,
              },
            }),
          ]
        : []),
    ]);
    revalidateBoards();
    revalidateTaskPages();
    const [c, k] = await Promise.all([cardOf(user.id, u.card), cardOf(user.id, u.child)]);
    return { card: c, child: k };
  } catch (e) {
    console.error("unlinkCards failed", e);
    return { error: mailErrorMessage(e) };
  }
}

// Split a thread off its card: it becomes a card of its own, in the same status
// as the card it came from (just below it), keeping its labels.
export async function removeThreadFromCard(threadId: string): Promise<{ card?: BoardEmail; thread?: BoardEmail; error?: string }> {
  const user = await requireUser();
  const row = await db.email.findUnique({
    where: { userId_threadId: { userId: user.id, threadId } },
    select: { id: true, parent: { select: { threadId: true, placements: { select: { workspaceId: true, laneId: true, position: true } } } } },
  });
  if (!row?.parent) return { error: "That email isn't part of a card." };
  const home = row.parent.placements[0];
  await db.$transaction([
    db.email.update({ where: { id: row.id }, data: { parentId: null } }),
    ...(home
      ? [
          db.placement.updateMany({
            where: { laneId: home.laneId, position: { gt: home.position } },
            data: { position: { increment: 1 } },
          }),
          db.placement.create({ data: { workspaceId: home.workspaceId, laneId: home.laneId, emailId: row.id, position: home.position + 1 } }),
        ]
      : []),
  ]);
  revalidateBoards();
  const [card, thread] = await Promise.all([cardOf(user.id, row.parent.threadId), cardOf(user.id, threadId)]);
  return { card, thread };
}

// A card's own title (empty goes back to the first email's subject) and summary.
// The card's title. (Its summary is the brief's "where it's at": a change to it
// goes through the brief, so it's dated and signed like the rest.)
export async function updateCard(threadId: string, patch: { title?: string; summary?: string }) {
  const user = await requireUser();
  if (patch.title !== undefined)
    await db.email.updateMany({ where: { userId: user.id, threadId }, data: { title: patch.title.trim().slice(0, 200) || null } });
  if (patch.summary !== undefined) await saveBrief(user.id, threadId, { whereItsAt: patch.summary }, user.name ?? "Me");
  revalidateBoards();
}

// The card's brief, changed from the page: signed with the user's name.
export async function updateBrief(threadId: string, patch: BriefPatch): Promise<SavedBrief> {
  const user = await requireUser();
  const saved = await saveBrief(user.id, threadId, patch, user.name ?? "Me");
  revalidateBoards();
  return saved;
}

// Chased whoever a card waits on (ask again on a day), or heard back from them.
export async function chaseCard(threadId: string, log: ChaseLog): Promise<ChaseState> {
  const user = await requireUser();
  if (!["chased", "replied", "later"].includes(log.outcome)) throw new Error("Unknown outcome");
  const saved = await logChase(user.id, threadId, log);
  revalidateBoards();
  return saved;
}

export async function undoChase(threadId: string, before: ChaseState): Promise<void> {
  const user = await requireUser();
  await restoreChase(user.id, threadId, before);
  revalidateBoards();
}

// ---------- lane templates ----------

// Add a template's lanes after any the workspace already has.
export async function applyLaneTemplate(workspaceId: string, lanes: TemplateLane[]): Promise<LaneDTO[]> {
  await ownWorkspace(workspaceId);
  const clean = parseTemplateLanes(lanes);
  const count = await db.lane.count({ where: { workspaceId } });
  const created = await db.$transaction(
    clean.map((l, i) =>
      db.lane.create({ data: { workspaceId, name: l.name, reopenOnReply: l.reopenOnReply, finished: !!l.finished, position: count + i } }),
    ),
  );
  revalidateBoards();
  return created.map((l) => laneDTO(l));
}

export async function saveLaneTemplate(name: string, lanes: TemplateLane[]): Promise<LaneTemplateDTO> {
  const user = await requireUser();
  await ensureTemplates(user);
  const clean = parseTemplateLanes(lanes);
  const last = await db.laneTemplate.aggregate({ where: { userId: user.id }, _max: { position: true } });
  const t = await db.laneTemplate.create({
    data: { userId: user.id, name: name.trim().slice(0, 80) || "My lanes", lanes: clean, position: (last._max.position ?? 0) + 1 },
  });
  revalidateBoards();
  return { id: t.id, name: t.name, builtIn: false, lanes: clean };
}

// Settings: a template's name and lists, changed.
export async function updateLaneTemplate(templateId: string, name: string, lanes: TemplateLane[]): Promise<{ template?: LaneTemplateDTO; error?: string }> {
  const user = await requireUser();
  const clean = parseTemplateLanes(lanes);
  if (!clean.length) return { error: "A template needs at least one list." };
  const res = await db.laneTemplate.updateMany({ where: { id: templateId, userId: user.id }, data: { name: name.trim().slice(0, 80) || "My lanes", lanes: clean } });
  if (!res.count) return { error: "That template can't be found." };
  revalidateBoards();
  return { template: { id: templateId, name: name.trim().slice(0, 80) || "My lanes", builtIn: false, lanes: clean } };
}

// Settings: the template a new board starts with.
export async function setDefaultLaneTemplate(templateId: string) {
  const user = await requireUser();
  const t = await db.laneTemplate.findFirst({ where: { id: templateId, userId: user.id }, select: { id: true } });
  if (t) await db.user.update({ where: { id: user.id }, data: { defaultTemplateId: t.id } });
}

// Settings: a label board back to standard, following All's lists: its own
// names, hiding and order go, and so do its own sections (their cards move up to
// the list each sits in).
export async function resetLabelBoard(labelId: string): Promise<{ customised: CustomisedBoard[]; moved: number }> {
  const user = await requireUser();
  const ws = await db.workspace.findUnique({ where: { userId_labelId: { userId: user.id, labelId: INBOX } }, select: { id: true } });
  if (!ws || typeof labelId !== "string" || !labelId) return { customised: await customisedBoards(user), moved: 0 };
  const sections = await db.lane.findMany({ where: { workspaceId: ws.id, labelId, parentId: { not: null } }, select: { id: true, parentId: true } });
  // Deepest first, so a section inside a section hands its cards up the chain.
  const ids = new Set(sections.map((s) => s.id));
  const top = (id: string): string => {
    const s = sections.find((x) => x.id === id);
    return s && ids.has(s.parentId!) ? top(s.parentId!) : s!.parentId!;
  };
  let moved = 0;
  for (const s of sections) {
    const res = await db.placement.updateMany({ where: { laneId: s.id }, data: { laneId: top(s.id) } });
    moved += res.count;
  }
  await db.$transaction([
    db.lane.deleteMany({ where: { id: { in: [...ids] }, workspaceId: ws.id } }),
    db.laneCustom.deleteMany({ where: { workspaceId: ws.id, labelId } }),
  ]);
  revalidateBoards();
  revalidatePath("/settings");
  return { customised: await customisedBoards(user), moved };
}

export async function deleteLaneTemplate(templateId: string) {
  const user = await requireUser();
  await db.laneTemplate.deleteMany({ where: { id: templateId, userId: user.id } });
  // The default gone: the first one is the default now.
  if (user.defaultTemplateId === templateId) await db.user.update({ where: { id: user.id }, data: { defaultTemplateId: null } });
  revalidateBoards();
}

// Settings: make the board's lists (All's own) the template's. A list with the
// same name is kept as it is; the others are renamed in order (a Done-type list
// to a Done-type one first), so cards and sections stay put. Lists left over are
// removed, their cards moving to the first list (a Done-type list's to the first
// Done-type one). A label's own extra lists are left alone.
export async function putTemplateOnBoard(templateId: string): Promise<{ moved?: number; removed?: string[]; customised?: CustomisedBoard[]; error?: string }> {
  const user = await requireUser();
  const t = await db.laneTemplate.findFirst({ where: { id: templateId, userId: user.id } });
  if (!t) return { error: "That template can't be found." };
  const want = parseTemplateLanes(t.lanes);
  if (!want.length) return { error: "That template has no lists." };
  const ws = await ensureMainWorkflow(user);
  const all = await db.lane.findMany({
    where: { workspaceId: ws.id },
    select: { id: true, name: true, parentId: true, labelId: true, finished: true },
    orderBy: { position: "asc" },
  });
  const top = all.filter((l) => !l.parentId && !l.labelId);
  const key = (n: string) => n.trim().toLowerCase();
  const pick = new Map<number, (typeof top)[number]>();
  const used = new Set<string>();
  const take = (i: number, ok: (l: (typeof top)[number]) => boolean) => {
    if (pick.has(i)) return;
    const l = top.find((x) => !used.has(x.id) && ok(x));
    if (!l) return;
    pick.set(i, l);
    used.add(l.id);
  };
  want.forEach((w, i) => take(i, (l) => key(l.name) === key(w.name)));
  want.forEach((w, i) => take(i, (l) => l.finished === !!w.finished));
  want.forEach((_, i) => take(i, () => true));

  // New lists for the rest, so there's somewhere to move cards to.
  const made = await db.$transaction(
    want.flatMap((w, i) =>
      pick.has(i) ? [] : [db.lane.create({ data: { workspaceId: ws.id, name: w.name, reopenOnReply: w.reopenOnReply, finished: !!w.finished, position: i } })],
    ),
  );
  let m = 0;
  const ids = want.map((_, i) => pick.get(i)?.id ?? made[m++].id);
  const first = ids[0];
  const firstDone = ids[want.findIndex((w) => w.finished)] ?? first;

  // Lists left over, with the sections under them.
  const leftover = top.filter((l) => !used.has(l.id));
  const under = (rootId: string) => {
    const out = [rootId];
    for (let i = 0; i < out.length; i++) for (const l of all) if (l.parentId === out[i]) out.push(l.id);
    return out;
  };
  const moves = leftover.map((l) => ({ from: under(l.id), to: l.finished ? firstDone : first }));
  const moved = await db.placement.count({ where: { laneId: { in: moves.flatMap((x) => x.from) } } });

  await db.$transaction([
    ...want.flatMap((w, i) =>
      pick.has(i) ? [db.lane.update({ where: { id: ids[i] }, data: { name: w.name, finished: !!w.finished, reopenOnReply: w.reopenOnReply, position: i } })] : [],
    ),
    ...moves.map((x) => db.placement.updateMany({ where: { laneId: { in: x.from } }, data: { laneId: x.to } })),
    ...(leftover.length ? [db.lane.deleteMany({ where: { id: { in: leftover.map((l) => l.id) } } })] : []),
  ]);
  revalidateBoards();
  return { moved, removed: leftover.map((l) => l.name), customised: await customisedBoards(user) };
}

// ---------- placing emails ----------

// Save the result of a drag (or a lane picked in the email panel):
// - `lanes`: the full email order of every lane that changed
// - `unsorted`: emails taken out of lanes, back to the unsorted list
// A card has one home, so placing it here moves it out of any other workflow.
// - `snapshots`: threads that may not have an Email record yet
export async function arrangeEmails(
  workspaceId: string,
  change: { lanes: { laneId: string; threadIds: string[] }[]; unsorted: string[]; snapshots: ThreadSnapshot[] },
) {
  const { user } = await ownWorkspace(workspaceId);
  const laneIds = change.lanes.map((l) => l.laneId);
  const owned = await db.lane.count({ where: { id: { in: laneIds }, workspaceId } });
  if (owned !== new Set(laneIds).size) throw new Error("Lane not found");

  for (const s of change.snapshots) await upsertEmail(user.id, s);
  const threadIds = [...change.unsorted, ...change.lanes.flatMap((l) => l.threadIds)];
  const emails = await db.email.findMany({ where: { userId: user.id, threadId: { in: threadIds } }, select: { id: true, threadId: true } });
  const idOf = new Map(emails.map((e) => [e.threadId, e.id]));

  // Which emails actually changed column, for the activity log (reorders aren't logged).
  const before = await db.placement.findMany({
    where: { emailId: { in: [...idOf.values()] } },
    select: { emailId: true, laneId: true, workspaceId: true },
  });
  const laneBefore = new Map(before.map((p) => [p.emailId, p.laneId]));
  const laneNames = new Map(
    (await db.lane.findMany({ where: { id: { in: laneIds } }, select: { id: true, name: true } })).map((l) => [l.id, l.name]),
  );
  const moves = [
    ...change.lanes.flatMap((l) =>
      l.threadIds
        .map((t) => idOf.get(t))
        .filter((id): id is string => !!id && laneBefore.get(id) !== l.laneId)
        .map((emailId) => ({ emailId, detail: laneNames.get(l.laneId) ?? "" })),
    ),
    ...change.unsorted
      .map((t) => idOf.get(t))
      .filter((id): id is string => !!id && before.some((p) => p.emailId === id && p.workspaceId === workspaceId))
      .map((emailId) => ({ emailId, detail: "" })),
  ];

  await db.$transaction([
    db.placement.deleteMany({
      where: { workspaceId, emailId: { in: change.unsorted.map((t) => idOf.get(t)).filter((x): x is string => !!x) } },
    }),
    ...change.lanes.flatMap((l) =>
      l.threadIds
        .filter((t) => idOf.has(t))
        .map((t, position) =>
          db.placement.upsert({
            where: { emailId: idOf.get(t)! },
            create: { workspaceId, laneId: l.laneId, emailId: idOf.get(t)!, position },
            update: {
              workspaceId,
              laneId: l.laneId,
              position,
              // A card put in a status is on show there (not archived), even back in the one it
              // was archived from (a reply brought it back to sort).
              archivedAt: null,
              // Moved by hand: no longer new (triage marks its own after this).
              ...(laneBefore.get(idOf.get(t)!) !== l.laneId ? { movedAt: new Date(), fresh: false } : {}),
            },
          }),
        ),
    ),
    db.activity.createMany({ data: moves.map((m) => ({ userId: user.id, workspaceId, kind: "moved", ...m })) }),
    // In a status it's being worked on, so not filed any more.
    db.email.updateMany({
      where: { id: { in: change.lanes.flatMap((l) => l.threadIds.map((t) => idOf.get(t)).filter((x): x is string => !!x)) }, hiddenAt: { not: null } },
      data: { hiddenAt: null },
    }),
    // A card put in a status counts as seen up to its latest message (if it never
    // was), so the next reply shows as new even if it was never opened here.
    db.$executeRaw`UPDATE "Email" SET "lastSeenAt" = "date" WHERE "lastSeenAt" IS NULL AND "id" = ANY(${[...idOf.values()]})`,
  ]);
  // Moved to another list: whatever was new on it has been dealt with.
  if (moves.length) await markSeen(user.id, { ids: moves.map((m) => m.emailId) });
  // Into a list: triaged, so out of Gmail's Inbox (the card is where it lives now).
  const intoList = new Set(change.lanes.flatMap((l) => l.threadIds.map((t) => idOf.get(t)).filter((id): id is string => !!id)));
  const placedNow = moves.map((m) => m.emailId).filter((id) => intoList.has(id));
  if (placedNow.length) await outOfInbox(user, placedNow).catch((e) => console.error("outOfInbox failed", e));
  // The calendar's Done entry: on the day a card goes into a finished status;
  // gone again if it comes back out (its newer one replaces it if it's done again).
  const finished = new Set(
    (await db.lane.findMany({ where: { workspaceId, finished: true }, select: { id: true } })).map((l) => l.id),
  );
  const wasDone = (id: string) => finished.has(laneBefore.get(id) ?? "");
  const nowDone = change.lanes
    .filter((l) => finished.has(l.laneId))
    .flatMap((l) => l.threadIds.map((t) => idOf.get(t)).filter((id): id is string => !!id && laneBefore.get(id) !== l.laneId));
  const undone = [
    ...change.lanes.filter((l) => !finished.has(l.laneId)).flatMap((l) => l.threadIds.map((t) => idOf.get(t))),
    ...change.unsorted.map((t) => idOf.get(t)),
  ].filter((id): id is string => !!id && wasDone(id));
  if (nowDone.length || undone.length) {
    await db.$transaction([
      db.cardEntry.deleteMany({ where: { emailId: { in: [...nowDone, ...undone] }, kind: "done" } }),
      db.cardEntry.createMany({ data: nowDone.map((emailId) => ({ emailId, kind: "done", title: "Done", start: new Date() })) }),
    ]);
  }
  revalidateBoards();
}

// ---------- instant messages (WhatsApp chats) ----------

// Importing is idempotent: a message is its chat, sender, time and text, so
// pasting or loading the same history again adds only what's new.
const messageKey = (m: { sender: string; sentAt: string; text: string }) =>
  createHash("sha256").update(`${m.sender}\u0000${m.sentAt}\u0000${m.text}`).digest("hex");

const chatMessageDTO = (m: {
  id: string;
  chatId: string;
  sender: string;
  sentAt: Date;
  text: string;
  sortedAt: Date | null;
  chat: { name: string };
  email: { threadId: string; title: string | null; subject: string } | null;
}): ChatMessageDTO => ({
  id: m.id,
  chatId: m.chatId,
  chat: m.chat.name,
  sender: m.sender,
  sentAt: m.sentAt.toISOString(),
  text: m.text,
  cardId: m.email?.threadId ?? null,
  cardTitle: m.email ? m.email.title || m.email.subject : null,
  sorted: !!m.email || !!m.sortedAt,
});
const messageInclude = { chat: { select: { name: true } }, email: { select: { threadId: true, title: true, subject: true } } } as const;

type PastedMessage = { sender: string; sentAt: string | null; text: string };
export async function importChat(
  name: string,
  messages: PastedMessage[],
  labelId?: string, // imported on a label's board: a new chat starts with that label
): Promise<{ chatId?: string; added?: number; skipped?: number; error?: string }> {
  const user = await requireUser();
  const chatName = name.trim().slice(0, 120);
  if (!chatName) return { error: "Say who the chat is with." };
  const { chat, added, keys } = await storeChat(user.id, chatName, messages, labelId);
  revalidateBoards();
  return { chatId: chat.id, added, skipped: keys.length - added };
}

// From WhatsApp, on a list's +: the pasted messages are kept in their chat (as an
// import is) and become a new card in that list.
export async function chatToCard(
  workspaceId: string,
  laneId: string,
  name: string,
  messages: PastedMessage[],
  title: string,
  labelId?: string,
): Promise<{ card?: BoardEmail; error?: string }> {
  const { user } = await ownWorkspace(workspaceId);
  const chatName = name.trim().slice(0, 120);
  if (!chatName) return { error: "Say who the chat is with." };
  if (messages.length > 1000) return { error: "That's a lot for one card: paste just the messages it's about." };
  const { chat, keys } = await storeChat(user.id, chatName, messages, labelId);
  const ids = (await db.chatMessage.findMany({ where: { chatId: chat.id, key: { in: keys } }, select: { id: true } })).map((m) => m.id);
  const res = await messagesToCard(workspaceId, ids, title, labelId);
  if (!res.card) return res;
  const lane = await db.lane.findFirst({ where: { id: laneId, workspaceId }, select: { id: true } });
  if (lane) {
    const row = await db.email.findUniqueOrThrow({ where: { userId_threadId: { userId: user.id, threadId: res.card.threadId } }, select: { id: true } });
    const last = await db.placement.aggregate({ where: { laneId: lane.id }, _max: { position: true } });
    await db.placement.create({ data: { emailId: row.id, workspaceId, laneId: lane.id, position: (last._max.position ?? -1) + 1 } });
  }
  return res;
}

// A chat's messages saved (the chat made if it's new); ones already there are
// skipped. Returns each pasted message's key.
async function storeChat(userId: string, chatName: string, messages: PastedMessage[], labelId?: string) {
  const now = new Date();
  // Messages pasted without a time (one copied on its own) are timed now, a second apart.
  const rows = messages
    .filter((m) => m.text.trim())
    .slice(0, 20000)
    .map((m, i) => {
      const sentAt = m.sentAt ?? new Date(now.getTime() + i * 1000).toISOString();
      const row = { sender: m.sender.trim().slice(0, 120), sentAt, text: m.text.slice(0, 20000) };
      return { ...row, key: messageKey(m.sentAt ? row : { ...row, sentAt: "" }) };
    });
  const chat = await db.chat.upsert({
    where: { userId_name: { userId, name: chatName } },
    create: { userId, name: chatName, labelIds: labelId?.startsWith("Label_") ? [labelId] : [] },
    update: {},
  });
  const res = await db.chatMessage.createMany({
    data: rows.map((r) => ({ chatId: chat.id, sender: r.sender, sentAt: new Date(r.sentAt), text: r.text, key: r.key })),
    skipDuplicates: true,
  });
  return { chat, added: res.count, keys: rows.map((r) => r.key) };
}

// Every chat, with how many of its messages are still to sort and its latest.
export async function fetchChats(): Promise<ChatDTO[]> {
  const user = await requireUser();
  const chats = await db.chat.findMany({ where: { userId: user.id }, orderBy: { name: "asc" } });
  if (!chats.length) return [];
  const ids = chats.map((c) => c.id);
  const [totals, open, lasts] = await Promise.all([
    db.chatMessage.groupBy({ by: ["chatId"], where: { chatId: { in: ids } }, _count: { _all: true } }),
    db.chatMessage.groupBy({ by: ["chatId"], where: { chatId: { in: ids }, emailId: null, sortedAt: null }, _count: { _all: true } }),
    Promise.all(ids.map((id) => db.chatMessage.findFirst({ where: { chatId: id }, orderBy: { sentAt: "desc" } }))),
  ]);
  return chats
    .map((c, i) => ({
      id: c.id,
      name: c.name,
      labelIds: c.labelIds,
      total: totals.find((t) => t.chatId === c.id)?._count._all ?? 0,
      toSort: open.find((t) => t.chatId === c.id)?._count._all ?? 0,
      last: lasts[i] ? { sender: lasts[i]!.sender, text: lasts[i]!.text.slice(0, 200), sentAt: lasts[i]!.sentAt.toISOString() } : null,
    }))
    .sort((a, b) => (b.last?.sentAt ?? "").localeCompare(a.last?.sentAt ?? ""));
}

export async function fetchChatMessages(chatId: string): Promise<ChatMessageDTO[]> {
  const user = await requireUser();
  const messages = await db.chatMessage.findMany({
    where: { chatId, chat: { userId: user.id } },
    orderBy: { sentAt: "asc" },
    include: messageInclude,
    take: 5000,
  });
  return messages.map(chatMessageDTO);
}

export async function setChatLabels(chatId: string, labelIds: string[]) {
  const user = await requireUser();
  await db.chat.updateMany({ where: { id: chatId, userId: user.id }, data: { labelIds: labelIds.filter((id) => id.startsWith("Label_")) } });
  revalidateBoards();
}

export async function renameChat(chatId: string, name: string): Promise<{ error?: string }> {
  const user = await requireUser();
  const clean = name.trim().slice(0, 120);
  if (!clean) return { error: "Give the chat a name." };
  if (await db.chat.findFirst({ where: { userId: user.id, name: clean, NOT: { id: chatId } } })) return { error: "There's already a chat with that name." };
  await db.chat.updateMany({ where: { id: chatId, userId: user.id }, data: { name: clean } });
  return {};
}

// Dealt with without a card (or put back to sort).
export async function setMessagesSorted(messageIds: string[], sorted: boolean) {
  const user = await requireUser();
  await db.chatMessage.updateMany({ where: { id: { in: messageIds }, chat: { userId: user.id } }, data: { sortedAt: sorted ? new Date() : null } });
}

// Messages split out onto a new card (a card with no email), titled and
// labelled from the chat; it starts off the board, in triage.
export async function messagesToCard(
  workspaceId: string,
  messageIds: string[],
  title: string,
  labelId?: string, // the label being looked through, so the card shows there too
): Promise<{ card?: BoardEmail; error?: string }> {
  const { user } = await ownWorkspace(workspaceId);
  const messages = await db.chatMessage.findMany({ where: { id: { in: messageIds }, chat: { userId: user.id } }, orderBy: { sentAt: "asc" }, include: { chat: true } });
  if (!messages.length) return { error: "Pick the messages for the card first." };
  const last = messages[messages.length - 1];
  const card = await db.email.create({
    data: {
      userId: user.id,
      workspaceId,
      threadId: `${LOCAL_PREFIX}${randomUUID()}`,
      subject: title.trim().slice(0, 200) || messages[0].text.slice(0, 80),
      from: last.sender || messages[0].chat.name,
      snippet: last.text.slice(0, 200),
      date: last.sentAt,
      labelIds: [...new Set([...messages[0].chat.labelIds, ...(labelId?.startsWith("Label_") ? [labelId] : [])])],
    },
  });
  await db.chatMessage.updateMany({ where: { id: { in: messages.map((m) => m.id) } }, data: { emailId: card.id, sortedAt: new Date() } });
  await db.activity.create({ data: { userId: user.id, workspaceId, emailId: card.id, kind: "ticket", detail: `From WhatsApp with ${messages[0].chat.name}` } });
  revalidateBoards();
  const full = await db.email.findUniqueOrThrow({ where: { id: card.id }, include: emailInclude });
  return { card: toBoardEmail(full) };
}

// Messages added to a card that's already there (an email's or a ticket).
export async function addMessagesToCard(cardThreadId: string, messageIds: string[], snapshot?: ThreadSnapshot): Promise<{ card?: BoardEmail; error?: string }> {
  const user = await requireUser();
  const row = snapshot
    ? await upsertEmail(user.id, snapshot)
    : await db.email.findUnique({ where: { userId_threadId: { userId: user.id, threadId: cardThreadId } } });
  if (!row) return { error: "That card no longer exists." };
  const cardId = row.parentId ?? row.id;
  await db.chatMessage.updateMany({ where: { id: { in: messageIds }, chat: { userId: user.id } }, data: { emailId: cardId, sortedAt: new Date() } });
  revalidateBoards();
  const full = await db.email.findUniqueOrThrow({ where: { id: cardId }, include: emailInclude });
  return { card: toBoardEmail(full) };
}

// WhatsApp messages pasted straight onto a card, as an email is added to one:
// kept in their chat (pasting the same again adds nothing new) and put on the card.
export async function addChatToCard(cardThreadId: string, name: string, messages: PastedMessage[]): Promise<{ card?: BoardEmail; added?: number; error?: string }> {
  const user = await requireUser();
  const chatName = name.trim().slice(0, 120);
  if (!chatName) return { error: "Say who the chat is with." };
  const row = await db.email.findUnique({ where: { userId_threadId: { userId: user.id, threadId: cardThreadId } }, select: { id: true, parentId: true } });
  if (!row) return { error: "That card no longer exists." };
  const cardId = row.parentId ?? row.id;
  const { chat, added, keys } = await storeChat(user.id, chatName, messages);
  await db.chatMessage.updateMany({ where: { chatId: chat.id, key: { in: keys } }, data: { emailId: cardId, sortedAt: new Date() } });
  revalidateBoards();
  const full = await db.email.findUniqueOrThrow({ where: { id: cardId }, include: emailInclude });
  return { card: toBoardEmail(full), added };
}

// Taken off its card: back in its chat, to sort again.
export async function removeMessageFromCard(messageId: string): Promise<{ card?: BoardEmail }> {
  const user = await requireUser();
  const m = await db.chatMessage.findFirst({ where: { id: messageId, chat: { userId: user.id } } });
  if (!m?.emailId) return {};
  await db.chatMessage.update({ where: { id: m.id }, data: { emailId: null, sortedAt: null } });
  revalidateBoards();
  const full = await db.email.findUnique({ where: { id: m.emailId }, include: emailInclude });
  return { card: full ? toBoardEmail(full) : undefined };
}

// ---------- calendar entries ----------

const entryCard = {
  select: {
    threadId: true,
    title: true,
    subject: true,
    from: true,
    summary: true,
    labelIds: true,
    workspaceId: true,
    tasks: { where: { done: true }, select: { title: true }, orderBy: { position: "desc" }, take: 3 },
  },
} as const;
type EntryCard = {
  threadId: string;
  title: string | null;
  subject: string;
  from: string;
  summary: string;
  labelIds: string[];
  workspaceId: string | null;
  tasks: { title: string }[];
};
// What a card says was done, at a glance: where things stand, else the
// ticked-off tasks. (A done entry the user renamed shows their words instead.)
const doneDetail = (c: EntryCard) => c.summary.trim().split("\n")[0] || c.tasks.map((t) => `✓ ${t.title}`).join(" · ");
const entryDTO = (e: { id: string; kind: string; title: string; start: Date; email: EntryCard }): CalendarEntryDTO => ({
  id: e.id,
  kind: e.kind === "done" ? "done" : "dated",
  title: e.title,
  start: e.start.toISOString(),
  cardId: e.email.threadId,
  cardTitle: e.email.title || e.email.subject,
  labelIds: e.email.labelIds,
  who: e.email.workspaceId ? "" : senderName(e.email.from),
  detail: e.kind === "done" ? doneDetail(e.email) : "",
});

// What the calendar shows for a range besides tasks and mail: the cards' own
// entries (kept in the app) and their linked meetings.
export async function fetchCalendarEntries(from: string, to: string): Promise<{ entries: CalendarEntryDTO[]; meetings: CalendarMeetingDTO[] }> {
  const user = await requireUser();
  const start = { gte: new Date(from), lt: new Date(to) };
  const [entries, meetings] = await Promise.all([
    db.cardEntry.findMany({ where: { email: { userId: user.id }, start }, include: { email: entryCard }, orderBy: { start: "asc" }, take: 1000 }),
    db.cardEvent.findMany({ where: { email: { userId: user.id }, cancelled: false, start }, include: { email: entryCard }, orderBy: { start: "asc" }, take: 1000 }),
  ]);
  return {
    entries: entries.map(entryDTO),
    meetings: meetings.map((m) => ({
      id: m.id,
      title: m.title,
      start: m.start.toISOString(),
      end: m.end.toISOString(),
      allDay: m.allDay,
      htmlLink: m.htmlLink,
      cardId: m.email.threadId,
      cardTitle: m.email.title || m.email.subject,
    })),
  };
}

// Today's calendar, for the Today panel: the tickets' events for the day, as the
// Calendar tab shows them (each ticket's own entries, dated or done, and the
// meetings linked to it), and the day's other Google Calendar events. A ticket's
// opens the ticket. from/to are the user's own midnights, so "today" is theirs.
export type TodayEvent = {
  id: string;
  title: string;
  about: string; // what it's about: its card (title, sender, summary), or where it is
  start: string;
  end: string;
  allDay: boolean;
  htmlLink: string;
  cardId: string | null;
  labelIds: string[];
};
type AboutCard = { title: string | null; subject: string; from: string; summary: string; workspaceId: string | null };
// A line on what a card is: its title when the event is named otherwise, who it's
// from, and the start of its summary.
const aboutCard = (title: string, c: AboutCard) => {
  const cardTitle = c.title || c.subject;
  const summary = c.summary.trim().split(/\r?\n/)[0];
  return [cardTitle && cardTitle !== title ? cardTitle : "", c.workspaceId ? "" : senderName(c.from), summary].filter(Boolean).join(" · ") || "On a card";
};
export async function fetchTodayEvents(from: string, to: string): Promise<{ events: TodayEvent[]; error?: string }> {
  const user = await requireUser();
  if (Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) return { events: [] };
  const card = { select: { threadId: true, labelIds: true, title: true, subject: true, from: true, summary: true, workspaceId: true } } as const;
  const day = { gte: new Date(from), lt: new Date(to) };
  try {
    // Google Calendar failing (not connected, signed out) still leaves the tickets' events.
    let googleError = "";
    const [google, entries, meetings] = await Promise.all([
      listEventsBetween(user, from, to).catch((e) => {
        googleError = calendarErrorMessage(e);
        return [];
      }),
      db.cardEntry.findMany({ where: { email: { userId: user.id }, start: day }, include: { email: card }, orderBy: { start: "asc" }, take: 50 }),
      db.cardEvent.findMany({ where: { email: { userId: user.id }, cancelled: false, start: day }, include: { email: card }, orderBy: { start: "asc" }, take: 50 }),
    ]);
    if (googleError && !entries.length && !meetings.length) return { events: [], error: googleError };
    // A Google event linked to a ticket shows once, as the ticket's.
    const linked = await db.cardEvent.findMany({ where: { email: { userId: user.id }, eventId: { in: google.map((e) => e.eventId) } }, include: { email: card } });
    const byEvent = new Map([...linked, ...meetings].map((l) => [l.eventId, l.email]));
    const fromGoogle = new Set(google.map((e) => e.eventId));
    const events: TodayEvent[] = [
      ...google.map((e) => {
        const c = byEvent.get(e.eventId);
        const about = c ? aboutCard(e.title, c) : [e.location, e.attendees.length ? `${e.attendees.length} invited` : ""].filter(Boolean).join(" · ") || "Google Calendar";
        return { id: e.eventId, title: e.title, about, start: e.start, end: e.end, allDay: e.allDay, htmlLink: e.htmlLink, cardId: c?.threadId ?? null, labelIds: c?.labelIds ?? [] };
      }),
      ...meetings
        .filter((m, i, all) => !fromGoogle.has(m.eventId) && all.findIndex((x) => x.eventId === m.eventId) === i)
        .map((m) => ({
          id: m.eventId,
          title: m.title,
          about: aboutCard(m.title, m.email),
          start: m.start.toISOString(),
          end: m.end.toISOString(),
          allDay: m.allDay,
          htmlLink: m.htmlLink,
          cardId: m.email.threadId,
          labelIds: m.email.labelIds,
        })),
      ...entries.map((x) => ({
        id: x.id,
        title: x.title,
        about: aboutCard(x.title, x.email),
        start: x.start.toISOString(),
        end: x.start.toISOString(),
        allDay: false,
        htmlLink: "",
        cardId: x.email.threadId,
        labelIds: x.email.labelIds,
      })),
    ];
    // All-day first, then by time.
    events.sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start));
    return { events };
  } catch (e) {
    console.error("fetchTodayEvents failed", e);
    return { events: [], error: calendarErrorMessage(e) };
  }
}

// Mail given a day of its own on the calendar: an entry on its card (the card it
// was added to, if it was), named after the email.
export async function addCardEntry(thread: ThreadSnapshot, title: string, start: string): Promise<CalendarEntryDTO> {
  const user = await requireUser();
  const row = await upsertEmail(user.id, thread);
  const entry = await db.cardEntry.create({
    data: { emailId: row.parentId ?? row.id, kind: "dated", title: title.trim().slice(0, 300) || "Untitled", start: new Date(start) },
    include: { email: entryCard },
  });
  return entryDTO(entry);
}

export async function updateCardEntry(id: string, patch: { title?: string; start?: string }) {
  const user = await requireUser();
  await db.cardEntry.updateMany({
    where: { id, email: { userId: user.id } },
    data: {
      ...(patch.title !== undefined ? { title: patch.title.trim().slice(0, 300) || "Untitled" } : {}),
      ...(patch.start ? { start: new Date(patch.start) } : {}),
    },
  });
}

export async function deleteCardEntry(id: string) {
  const user = await requireUser();
  await db.cardEntry.deleteMany({ where: { id, email: { userId: user.id } } });
}

// ---------- notes ----------

export async function addNote(thread: ThreadSnapshot, body: string): Promise<NoteDTO> {
  const user = await requireUser();
  const email = await upsertEmail(user.id, thread);
  const note = await db.note.create({ data: { emailId: email.id, body: body.trim() } });
  await db.activity.create({ data: { userId: user.id, emailId: email.id, kind: "note", detail: note.body.slice(0, 120) } });
  return { id: note.id, body: note.body, createdAt: note.createdAt.toISOString() };
}

export async function deleteNote(noteId: string) {
  const user = await requireUser();
  await db.note.deleteMany({ where: { id: noteId, email: { userId: user.id } } });
}

// A note's text changed, or the note marked out of date (superseded: kept, but
// greyed out). An empty text is refused (delete it instead).
export async function updateNote(noteId: string, body?: string, superseded?: boolean): Promise<{ error?: string }> {
  const user = await requireUser();
  const text = body?.trim().slice(0, 10_000);
  if (body !== undefined && !text) return { error: "A note can't be empty: delete it instead." };
  const res = await db.note.updateMany({
    where: { id: noteId, email: { userId: user.id } },
    data: { ...(text ? { body: text } : {}), ...(superseded !== undefined ? { superseded } : {}) },
  });
  return res.count ? {} : { error: `No note ${noteId}.` };
}

// ---------- links ----------

// Only web links are kept, so a saved link can't run script when opened.
function cleanUrl(raw: string): string | null {
  const text = raw.trim();
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export async function addLink(thread: ThreadSnapshot, rawUrl: string, title: string): Promise<{ link?: LinkDTO; error?: string }> {
  const user = await requireUser();
  const url = cleanUrl(rawUrl);
  if (!url || url.length > 2000) return { error: "That doesn't look like a web link." };
  const email = await upsertEmail(user.id, thread);
  const name = title.trim().slice(0, 200);
  // The same Margo case again: the one link, with its new title.
  const same = readCaseUrl(url) ? margoCases(await db.ticketLink.findMany({ where: { emailId: email.id } })).find((c) => c.caseId === readCaseUrl(url)!.caseId) : undefined;
  const link = same
    ? await db.ticketLink.update({ where: { id: same.linkId }, data: { url, ...(name ? { title: name } : {}) } })
    : await db.ticketLink.create({ data: { emailId: email.id, url, title: name } });
  return { link: { id: link.id, url: link.url, title: link.title } };
}

export async function deleteLink(linkId: string) {
  const user = await requireUser();
  await db.ticketLink.deleteMany({ where: { id: linkId, email: { userId: user.id } } });
}

// ---------- tasks ----------

const taskDTO = (t: { id: string; title: string; notes: string; done: boolean; dueDate: Date | null; dueTime: boolean; owner: string }): TaskDTO => ({
  id: t.id,
  title: t.title,
  notes: t.notes,
  done: t.done,
  dueDate: t.dueDate?.toISOString() ?? null,
  dueTime: t.dueTime,
  owner: t.owner,
});

const revalidateTaskPages = () => {
  revalidatePath("/tasks");
  revalidatePath("/dashboard");
};

// Adds to the end of the card's task list, or to the top. owner: who does it.
export async function addTask(thread: ThreadSnapshot, title: string, dueDate: string | null, dueTime = false, atTop = false, owner = ""): Promise<TaskDTO> {
  const user = await requireUser();
  const email = await upsertEmail(user.id, thread);
  const ends = await db.task.aggregate({ where: { emailId: email.id }, _min: { position: true }, _max: { position: true } });
  const position = atTop ? (ends._min.position ?? 0) - 1 : (ends._max.position ?? -1) + 1;
  const task = await db.task.create({
    data: { userId: user.id, emailId: email.id, title: title.trim(), dueDate: dueDate ? new Date(dueDate) : null, dueTime: !!dueDate && dueTime, position, owner: normaliseOwner(owner) },
  });
  await db.activity.create({ data: { userId: user.id, emailId: email.id, kind: "task", detail: task.title } });
  revalidateTaskPages();
  return taskDTO(task);
}

// Cards with open tasks that aren't in a status (filed tickets made from the
// Tasks tab, emails in the first column): the board doesn't load them itself.
export async function fetchOffBoardTaskCards(): Promise<BoardEmail[]> {
  const user = await requireUser();
  const cards = await db.email.findMany({
    where: { userId: user.id, parentId: null, placements: { none: {} }, tasks: { some: { done: false } } },
    include: emailInclude,
    take: 300,
  });
  return cards.map((c) => toBoardEmail(c));
}

export async function updateTask(
  taskId: string,
  patch: { done?: boolean; title?: string; notes?: string; dueDate?: string | null; dueTime?: boolean; owner?: string },
) {
  const user = await requireUser();
  await db.task.updateMany({
    where: { id: taskId, userId: user.id },
    data: {
      ...(patch.done !== undefined ? { done: patch.done } : {}),
      ...(patch.title !== undefined ? { title: patch.title.trim().slice(0, 300) || "Untitled task" } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes.slice(0, 5000) } : {}),
      ...(patch.owner !== undefined ? { owner: normaliseOwner(patch.owner) } : {}),
      ...(patch.dueDate !== undefined
        ? { dueDate: patch.dueDate ? new Date(patch.dueDate) : null, dueTime: !!patch.dueDate && !!patch.dueTime }
        : {}),
    },
  });
  if (patch.done) {
    const task = await db.task.findFirst({ where: { id: taskId, userId: user.id } });
    if (task) await db.activity.create({ data: { userId: user.id, emailId: task.emailId, kind: "taskDone", detail: task.title } });
  }
  revalidateTaskPages();
}

// Names tasks have been given before, most used first: offered when choosing an owner.
export async function fetchTaskOwners(): Promise<string[]> {
  const user = await requireUser();
  const rows = await db.task.groupBy({ by: ["owner"], where: { userId: user.id, owner: { not: "" } }, _count: { owner: true } });
  return rows.sort((a, b) => b._count.owner - a._count.owner).map((r) => r.owner).slice(0, 100);
}

// Who cards have waited on and tasks have been given to, most used first:
// offered when saying who a card is waiting on. Long ones are sentences, not names.
export async function fetchWaitingNames(): Promise<string[]> {
  const user = await requireUser();
  const [cards, tasks] = await Promise.all([
    db.email.groupBy({ by: ["waitingOn"], where: { userId: user.id, waitingOn: { not: "" } }, _count: { waitingOn: true } }),
    db.task.groupBy({ by: ["owner"], where: { userId: user.id, owner: { not: "" } }, _count: { owner: true } }),
  ]);
  const uses = new Map<string, { name: string; n: number }>();
  for (const { name, n } of [...cards.map((r) => ({ name: r.waitingOn, n: r._count.waitingOn })), ...tasks.map((r) => ({ name: r.owner, n: r._count.owner }))]) {
    const clean = name.trim();
    if (clean.length > 40 || isMine(clean, user.name) || normaliseOwner(clean) === AGENT) continue;
    const had = uses.get(clean.toLowerCase());
    uses.set(clean.toLowerCase(), { name: had?.name ?? clean, n: (had?.n ?? 0) + n });
  }
  return [...uses.values()].sort((a, b) => b.n - a.n).map((x) => x.name).slice(0, 100);
}

// A card's tasks in their new order.
export async function reorderTasks(taskIds: string[]) {
  const user = await requireUser();
  await db.$transaction(
    taskIds.slice(0, 500).map((id, position) => db.task.updateMany({ where: { id, userId: user.id }, data: { position } })),
  );
  revalidateTaskPages();
}

export async function deleteTask(taskId: string) {
  const user = await requireUser();
  await db.task.deleteMany({ where: { id: taskId, userId: user.id } });
  revalidateTaskPages();
}

// ---------- meetings (Google Calendar) ----------

// What changes on a card when its meetings change: the events, and the tasks
// (linking adds the meeting as a task with its time).
type MeetingResult = { events?: EventDTO[]; tasks?: TaskDTO[]; error?: string };

async function meetingsOf(emailId: string): Promise<{ events: EventDTO[]; tasks: TaskDTO[] }> {
  const [events, tasks] = await Promise.all([
    db.cardEvent.findMany({ where: { emailId }, orderBy: { start: "asc" } }),
    db.task.findMany({ where: { emailId }, orderBy: { position: "asc" } }),
  ]);
  return { events: events.map(eventDTO), tasks: tasks.map(taskDTO) };
}

const meetingTitle = (title: string) => `Meeting: ${title}`.slice(0, 300);
// A task's due date for an event: its start, or midday of an all-day event's day
// (as date-only tasks are kept).
const dueOf = (ev: { start: string; allDay: boolean }) => new Date(ev.allDay ? `${ev.start.slice(0, 10)}T12:00:00Z` : ev.start);

// Upcoming events to link, those with people from this card first.
export async function findEvents(query: string, people: string[]): Promise<{ events: CalendarEvent[]; error?: string }> {
  const user = await requireUser();
  try {
    const events = await listEvents(user, query.slice(0, 200));
    const known = new Set(people.map((p) => p.toLowerCase()).filter((p) => p !== user.email.toLowerCase()));
    const shared = (e: CalendarEvent) => e.attendees.some((a) => known.has(a));
    const soon = events.filter((e) => new Date(e.end).getTime() >= Date.now() - 86_400_000);
    return { events: [...soon.filter(shared), ...soon.filter((e) => !shared(e))] };
  } catch (e) {
    console.error("findEvents failed", e);
    return { events: [], error: calendarErrorMessage(e) };
  }
}

// Link an event to the card, and put it at the top of the card's tasks with its
// time, so it's the next action (on Today and in the calendar view).
async function linkToCard(userId: string, emailId: string, ev: CalendarEvent) {
  const existing = await db.cardEvent.findUnique({ where: { emailId_eventId: { emailId, eventId: ev.eventId } } });
  if (existing) return;
  const top = await db.task.aggregate({ where: { emailId }, _min: { position: true } });
  const task = await db.task.create({
    data: {
      userId,
      emailId,
      title: meetingTitle(ev.title),
      dueDate: dueOf(ev),
      dueTime: !ev.allDay,
      position: (top._min.position ?? 0) - 1,
    },
  });
  await db.cardEvent.create({
    data: {
      emailId,
      eventId: ev.eventId,
      title: ev.title,
      start: new Date(ev.start),
      end: new Date(ev.end),
      allDay: ev.allDay,
      htmlLink: ev.htmlLink,
      taskId: task.id,
    },
  });
  await db.activity.create({ data: { userId, emailId, kind: "task", detail: task.title } });
  revalidateTaskPages();
}

export async function linkEvent(thread: ThreadSnapshot, eventId: string): Promise<MeetingResult> {
  const user = await requireUser();
  try {
    const ev = await getEvent(user, eventId);
    if (!ev || ev.cancelled) return { error: "That event no longer exists." };
    const email = await upsertEmail(user.id, thread);
    await linkToCard(user.id, email.id, ev);
    return meetingsOf(email.id);
  } catch (e) {
    console.error("linkEvent failed", e);
    return { error: calendarErrorMessage(e) };
  }
}

const isAddress = (s: string) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s);

// A new event in the user's calendar, linked to the card. People listed are
// invited (Google emails them).
export async function createCardEvent(
  thread: ThreadSnapshot,
  input: { title: string; start: string; end: string; timeZone: string; attendees: string[]; description: string },
): Promise<MeetingResult> {
  const user = await requireUser();
  const start = new Date(input.start);
  const end = new Date(input.end);
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || end <= start) return { error: "Pick a start, and an end after it." };
  try {
    const ev = await createEvent(user, {
      title: input.title.trim().slice(0, 300) || thread.subject,
      start: start.toISOString(),
      end: end.toISOString(),
      timeZone: input.timeZone.slice(0, 64) || "UTC",
      attendees: [...new Set(input.attendees.map((a) => a.trim().toLowerCase()))].filter(isAddress).slice(0, 50),
      description: input.description.slice(0, 5000),
    });
    const email = await upsertEmail(user.id, thread);
    await linkToCard(user.id, email.id, ev);
    return meetingsOf(email.id);
  } catch (e) {
    console.error("createCardEvent failed", e);
    return { error: calendarErrorMessage(e) };
  }
}

// Take an event off the card (the event itself stays in Calendar). Its task
// goes too, unless it was ticked off.
export async function unlinkEvent(id: string): Promise<MeetingResult> {
  const user = await requireUser();
  const row = await db.cardEvent.findFirst({ where: { id, email: { userId: user.id } } });
  if (!row) return {};
  await db.$transaction([
    db.cardEvent.delete({ where: { id: row.id } }),
    ...(row.taskId ? [db.task.deleteMany({ where: { id: row.taskId, userId: user.id, done: false } })] : []),
  ]);
  revalidateTaskPages();
  return meetingsOf(row.emailId);
}

// Bring a card's linked events up to date with Calendar: a moved meeting moves
// its task; a deleted one is marked cancelled.
export async function refreshCardEvents(cardThreadId: string): Promise<MeetingResult> {
  const user = await requireUser();
  const card = await db.email.findUnique({
    where: { userId_threadId: { userId: user.id, threadId: cardThreadId } },
    include: { events: true },
  });
  if (!card || card.events.length === 0) return {};
  try {
    let changed = false;
    for (const row of card.events) {
      const ev = await getEvent(user, row.eventId);
      if (!ev || ev.cancelled) {
        if (!row.cancelled) {
          await db.cardEvent.update({ where: { id: row.id }, data: { cancelled: true } });
          changed = true;
        }
        continue;
      }
      const same =
        ev.start === row.start.toISOString() &&
        ev.end === row.end.toISOString() &&
        ev.allDay === row.allDay &&
        ev.title === row.title &&
        ev.htmlLink === row.htmlLink &&
        !row.cancelled;
      if (same) continue;
      changed = true;
      await db.cardEvent.update({
        where: { id: row.id },
        data: { title: ev.title, start: new Date(ev.start), end: new Date(ev.end), allDay: ev.allDay, htmlLink: ev.htmlLink, cancelled: false },
      });
      if (row.taskId)
        await db.task.updateMany({
          where: { id: row.taskId, userId: user.id, done: false },
          data: { title: meetingTitle(ev.title), dueDate: dueOf(ev), dueTime: !ev.allDay },
        });
    }
    if (changed) revalidateTaskPages();
    return changed ? meetingsOf(card.id) : {};
  } catch (e) {
    // Not connected, offline...: keep showing what was last seen.
    console.error("refreshCardEvents failed", e);
    return { error: calendarErrorMessage(e) };
  }
}

// ---------- deleting (Gmail's Trash) ----------

// Move a card's emails to Gmail's Trash and take the card off the board. Its
// notes and next actions are kept, so Undo brings everything back.
export async function trashCard(threadIds: string[]): Promise<{ error?: string }> {
  const user = await requireUser();
  try {
    for (const t of threadIds.filter((t) => !isLocalThread(t))) {
      const labelIds = await trashThread(user, t, true);
      await db.email.updateMany({ where: { userId: user.id, threadId: t }, data: { labelIds } });
    }
    await db.placement.deleteMany({ where: { email: { userId: user.id, threadId: { in: threadIds } } } });
    revalidateBoards();
    return {};
  } catch (e) {
    console.error("trashCard failed", e);
    return { error: mailErrorMessage(e) };
  }
}

export async function untrashCard(threadIds: string[]): Promise<{ error?: string }> {
  const user = await requireUser();
  try {
    for (const t of threadIds.filter((t) => !isLocalThread(t))) {
      const labelIds = await trashThread(user, t, false);
      await db.email.updateMany({ where: { userId: user.id, threadId: t }, data: { labelIds } });
    }
    revalidateBoards();
    return {};
  } catch (e) {
    console.error("untrashCard failed", e);
    return { error: mailErrorMessage(e) };
  }
}

// ---------- hiding from the first column ----------

// File an email that doesn't need tracking (it shows again when a newer message
// arrives), or bring it back. Nothing changes in Gmail.
// ---------- start date ----------

// The day to start from (yyyy-mm-dd, the user's own calendar day), or none: mail
// before it stays out of triage. Nothing changes in Gmail or on the board.
export async function setStartDate(day: string | null): Promise<string | null> {
  const user = await requireUser();
  const valid = typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(`${day}T00:00:00Z`));
  const startDate = valid ? new Date(`${day}T00:00:00Z`) : null;
  await db.user.update({ where: { id: user.id }, data: { startDate } });
  revalidateBoards();
  revalidatePath("/settings");
  return startDate ? startDate.toISOString().slice(0, 10) : null;
}

// ---------- ignored senders ----------

const cleanAddress = (a: string) => a.trim().toLowerCase().replace(/[^\w.@+-]/g, "").slice(0, 200);

// The address mail about a label goes out from; null for none. Returns them all.
export async function setSendFrom(labelId: string, address: string | null): Promise<SendFrom> {
  const user = await requireUser();
  const rules = readSendFrom(user.sendFrom);
  const a = address ? cleanAddress(address) : "";
  if (address && !/^[^@]+@[^@]+$/.test(a)) return rules;
  if (!labelId.startsWith("Label_")) return rules;
  if (a) rules[labelId] = a;
  else delete rules[labelId];
  await db.user.update({ where: { id: user.id }, data: { sendFrom: rules } });
  revalidatePath("/settings");
  return rules;
}

// Silence senders (newsletters, notifications): their mail stays out of the Inbox
// column from now on. Nothing changes in Gmail. Returns the full list.
export async function ignoreSenders(addresses: string[]): Promise<string[]> {
  const user = await requireUser();
  const add = addresses.map(cleanAddress).filter((a) => a.includes("@"));
  const list = [...new Set([...user.ignoredSenders, ...add])].slice(-500);
  await db.user.update({ where: { id: user.id }, data: { ignoredSenders: list } });
  revalidateBoards();
  return list;
}

export async function unignoreSender(address: string): Promise<string[]> {
  const user = await requireUser();
  const list = user.ignoredSenders.filter((a) => a !== cleanAddress(address));
  await db.user.update({ where: { id: user.id }, data: { ignoredSenders: list } });
  revalidateBoards();
  revalidatePath("/settings");
  return list;
}

// Senders worth seeing: their mail in Gmail's Promotions, Social or Forums
// tabs shows with the Primary mail instead of folded into the tray.
export async function allowSender(address: string): Promise<string[]> {
  const user = await requireUser();
  const a = cleanAddress(address);
  if (!a.includes("@")) return user.allowedSenders;
  const list = [...new Set([...user.allowedSenders, a])].slice(-500);
  await db.user.update({ where: { id: user.id }, data: { allowedSenders: list } });
  revalidateBoards();
  return list;
}

// Senders learned from what the user does with their mail (a status, filed, a
// label): their mail in the tray is flagged as likely to matter. Never the
// user's own address or domain, nor one they told it to forget. Returns the list.
export async function rememberSenders(keys: string[]): Promise<string[]> {
  const user = await requireUser();
  const own = senderKey(user.email);
  const add = keys
    .map(cleanAddress)
    .filter((k) => k.includes(".") && k !== own && k !== user.email.toLowerCase() && !user.forgottenSenders.includes(k));
  const list = [...new Set([...user.knownSenders, ...add])].slice(-1000);
  if (list.length !== user.knownSenders.length) await db.user.update({ where: { id: user.id }, data: { knownSenders: list } });
  return list;
}

export async function forgetSender(key: string): Promise<string[]> {
  const user = await requireUser();
  const k = cleanAddress(key);
  const list = user.knownSenders.filter((x) => x !== k);
  const forgotten = [...new Set([...user.forgottenSenders, k])].slice(-1000);
  await db.user.update({ where: { id: user.id }, data: { knownSenders: list, forgottenSenders: forgotten } });
  revalidateBoards();
  revalidatePath("/settings");
  return list;
}

export async function unallowSender(address: string): Promise<string[]> {
  const user = await requireUser();
  const list = user.allowedSenders.filter((a) => a !== cleanAddress(address));
  await db.user.update({ where: { id: user.id }, data: { allowedSenders: list } });
  revalidateBoards();
  revalidatePath("/settings");
  return list;
}

// ---------- the Inbox view ----------

// Done: cards in a finished list or archived from any list, newest first,
// including those that have dropped off the board. Filed: emails set aside as information (no status),
// until a newer message brings them back to triage.
export async function fetchFiled(): Promise<{ done: FiledCard[]; filed: FiledCard[]; error?: string }> {
  const user = await requireUser();
  try {
    const [done, filed] = await Promise.all([
      db.placement.findMany({
        where: { workspace: { userId: user.id }, OR: [{ lane: { finished: true } }, { archivedAt: { not: null } }] },
        orderBy: { movedAt: "desc" },
        take: 300,
        include: { lane: { select: { id: true, name: true } }, email: { include: emailInclude } },
      }),
      db.email.findMany({
        where: { userId: user.id, hiddenAt: { not: null }, parentId: null, placements: { none: {} } },
        orderBy: { hiddenAt: "desc" },
        take: 300,
        include: emailInclude,
      }),
    ]);
    return {
      done: done.map((p) => ({ card: toBoardEmail(p.email), at: p.movedAt.toISOString(), laneId: p.lane.id, status: p.lane.name })),
      filed: filed
        .map((e) => ({ card: toBoardEmail(e), at: e.hiddenAt!.toISOString() }))
        .filter((f) => f.card.hidden),
    };
  } catch (e) {
    console.error("fetchFiled failed", e);
    return { done: [], filed: [], error: "Couldn't load these. Try again." };
  }
}

// Filing a card takes all its threads out of Gmail's inbox, so the inbox is left
// with only what's still to sort. Unfiling puts the card's own thread back there,
// where triage looks for it. Returns each changed thread's labels after.
export async function setHidden(thread: ThreadSnapshot, hidden: boolean): Promise<Record<string, string[]>> {
  const user = await requireUser();
  const email = await upsertEmail(user.id, thread);
  const threadIds = hidden
    ? [email.threadId, ...(await db.email.findMany({ where: { parentId: email.id }, select: { threadId: true } })).map((t) => t.threadId)]
    : [email.threadId];
  const labelIds: Record<string, string[]> = {};
  for (const t of threadIds.filter((t) => !isLocalThread(t))) {
    labelIds[t] = hidden ? await modifyThreadLabels(user, t, [], ["INBOX"]) : await modifyThreadLabels(user, t, ["INBOX"], []);
    await db.email.updateMany({ where: { userId: user.id, threadId: t }, data: { labelIds: labelIds[t] } });
  }
  await db.email.update({ where: { id: email.id }, data: { hiddenAt: hidden ? new Date() : null } });
  // Filed from the board: it leaves its status too (it isn't done, just kept).
  if (hidden) await db.placement.deleteMany({ where: { emailId: email.id } });
  revalidateBoards();
  return labelIds;
}

// Several at once (a list's Archive all): each as setHidden does it, in turn.
export async function setHiddenMany(threads: ThreadSnapshot[], hidden: boolean): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const t of (Array.isArray(threads) ? threads : []).slice(0, 300)) Object.assign(out, await setHidden(t, hidden));
  return out;
}

// ---------- triage (the Inbox view) ----------

// New mail is dealt with once, here: a label is either an archive or work being
// tracked. Archive: given the labels (or none), out of Gmail's Inbox and off the
// board until a newer message arrives. Track: given the labels, out of the Inbox,
// at the top of the board's first list (To do). Returns each thread's labels after.
export async function triageThreads(
  threads: ThreadSnapshot[],
  labelIds: string[],
  to: "archive" | "track",
): Promise<{ labelIds: Record<string, string[]>; error?: string }> {
  const user = await requireUser();
  const list = (Array.isArray(threads) ? threads : []).slice(0, 100);
  const add = [...new Set(Array.isArray(labelIds) ? labelIds : [])].filter((l) => typeof l === "string" && l.startsWith("Label_"));
  if (to !== "archive" && to !== "track") return { labelIds: {}, error: "Archive or track?" };
  const out: Record<string, string[]> = {};
  try {
    const rows = [];
    for (const s of list) rows.push(await upsertEmail(user.id, s));
    // Tracked work lives under a label: never on the board with none.
    if (to === "track" && !add.length && rows.some((r) => !r.labelIds.some((l) => l.startsWith("Label_"))))
      return { labelIds: {}, error: "Track needs a label: pick one, then Track." };
    for (const row of rows) {
      if (isLocalThread(row.threadId)) {
        const next = [...new Set([...row.labelIds.filter((l) => l !== INBOX), ...add])];
        await db.email.update({ where: { id: row.id }, data: { labelIds: next } });
        out[row.threadId] = next;
        continue;
      }
      out[row.threadId] = await modifyThreadLabels(user, row.threadId, add, [INBOX]);
      await db.email.update({ where: { id: row.id }, data: { labelIds: out[row.threadId] } });
    }
    const ids = rows.map((r) => r.id);
    if (to === "archive") {
      await db.$transaction([
        db.email.updateMany({ where: { id: { in: ids } }, data: { hiddenAt: new Date() } }),
        db.placement.deleteMany({ where: { emailId: { in: ids } } }),
      ]);
      revalidateBoards();
    } else {
      const ws = await ensureMainWorkflow(user);
      const first = await db.lane.findFirst({
        where: { workspaceId: ws.id, parentId: null, labelId: null, finished: false },
        orderBy: { position: "asc" },
        select: { id: true },
      });
      if (!first) return { labelIds: out, error: "The board has no list to put it in. Add one first." };
      const already = await db.placement.findMany({
        where: { laneId: first.id, emailId: { notIn: ids } },
        orderBy: { position: "asc" },
        select: { email: { select: { threadId: true } } },
      });
      const fresh = rows.map((r) => r.threadId);
      await arrangeEmails(ws.id, { lanes: [{ laneId: first.id, threadIds: [...fresh, ...already.map((p) => p.email.threadId)] }], unsorted: [], snapshots: [] });
      // New on the board: marked so, at the top, until opened or moved.
      await db.placement.updateMany({ where: { emailId: { in: ids } }, data: { fresh: true } });
    }
    return { labelIds: out };
  } catch (e) {
    console.error("triageThreads failed", e);
    return { labelIds: out, error: mailErrorMessage(e) };
  }
}

// Undo for triageThreads: back in the Inbox to triage, the labels it was given taken off.
export async function untriageThreads(threadIds: string[], addedLabelIds: string[]): Promise<{ labelIds: Record<string, string[]>; error?: string }> {
  const user = await requireUser();
  const remove = (Array.isArray(addedLabelIds) ? addedLabelIds : []).filter((l) => typeof l === "string" && l.startsWith("Label_"));
  const ids = (Array.isArray(threadIds) ? threadIds : []).slice(0, 100);
  const out: Record<string, string[]> = {};
  try {
    const rows = await db.email.findMany({ where: { userId: user.id, threadId: { in: ids } }, select: { id: true, threadId: true, labelIds: true } });
    for (const row of rows) {
      out[row.threadId] = isLocalThread(row.threadId)
        ? row.labelIds.filter((l) => !remove.includes(l))
        : await modifyThreadLabels(user, row.threadId, [INBOX], remove);
      await db.email.update({ where: { id: row.id }, data: { labelIds: out[row.threadId], hiddenAt: null } });
    }
    await db.placement.deleteMany({ where: { emailId: { in: rows.map((r) => r.id) } } });
    revalidateBoards();
    return { labelIds: out };
  } catch (e) {
    console.error("untriageThreads failed", e);
    return { labelIds: out, error: mailErrorMessage(e) };
  }
}

// What was archived lately (from the Inbox or a list's Remove), newest first, so
// any of it can go back to the Inbox after Undo has gone.
export async function fetchRecentlyArchived(): Promise<BoardEmail[]> {
  const user = await requireUser();
  const since = new Date(Date.now() - 14 * 86_400_000);
  const [archived, tracked] = await Promise.all([
    db.email.findMany({
      where: { userId: user.id, parentId: null, hiddenAt: { gte: since }, placements: { none: {} } },
      orderBy: { hiddenAt: "desc" },
      take: 40,
      include: emailInclude,
    }),
    // Tracked from the Inbox and not touched since: still marked New on a board.
    db.email.findMany({
      where: { userId: user.id, parentId: null, placements: { some: { fresh: true, archivedAt: null, movedAt: { gte: since } } } },
      take: 40,
      include: { ...emailInclude, placements: { select: { workspaceId: true, archivedAt: true, fresh: true, movedAt: true, lane: { select: { id: true, finished: true } } } } },
    }),
  ]);
  const when = (e: (typeof tracked)[number]) => e.placements[0]?.movedAt ?? e.date;
  const list = [
    ...archived.map((e) => ({ at: e.hiddenAt!, card: toBoardEmail(e) })).filter((x) => x.card.hidden),
    ...tracked.map((e) => ({ at: when(e), card: toBoardEmail(e) })),
  ];
  return list.sort((x, y) => +y.at - +x.at).slice(0, 40).map((x) => x.card);
}

// Back to the Inbox to triage again, keeping its labels.
export async function backToInbox(threadIds: string[]): Promise<{ labelIds: Record<string, string[]>; error?: string }> {
  return untriageThreads(threadIds, []);
}

// Likely labels for new mail, best first, each with the reason it's offered.
// Evidence, strongest first: a case reference or the same subject on mail
// already filed (a reply to something under a label); an open card with the
// sender (live correspondence); where their mail has gone before, counting
// recent mail more than old, their own address more than their organisation's.
// Then words the subject shares with filed mail (see subjectWords).
// Mail the app hasn't seen yet is looked up in Gmail, one search for all the
// senders it knows nothing about.
export type LabelSuggestion = { id: string; why: string };
type SuggestItem = { threadId: string; from: string; subject: string };

const SUBJECT_PREFIX = /^\s*((re|fwd?|aw|sv|antw)\s*(\[\d+\])?\s*:\s*)+/i;
const normSubject = (s: string) => s.replace(SUBJECT_PREFIX, "").replace(/\s+/g, " ").trim().toLowerCase();
// Case and reference numbers: 5+ characters with a digit, not a date.
const refsIn = (s: string) =>
  [...new Set(s.split(/[^A-Za-z0-9/-]+/).map((t) => t.replace(/^[-/]+|[-/]+$/g, "")))].filter(
    (t) => t.length >= 5 && /\d/.test(t) && !/^\d{1,4}[-/]\d{1,2}([-/]\d{1,4})?$/.test(t),
  );
// The first few words of a subject to match on.
const subjectWords = (s: string) => keywords(s.replace(SUBJECT_PREFIX, "")).slice(0, 6);
const agoText = (d: Date) => {
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
  return days < 1 ? "today" : days < 14 ? `${days}d ago` : days < 60 ? `${Math.round(days / 7)}w ago` : `${Math.round(days / 30)}mo ago`;
};

export async function suggestLabels(items: SuggestItem[]): Promise<Record<string, LabelSuggestion[]>> {
  const user = await requireUser();
  const list = (Array.isArray(items) ? items : [])
    .filter((i) => i && typeof i.threadId === "string" && typeof i.from === "string")
    .slice(0, 100)
    .map((i) => ({ threadId: i.threadId, address: senderAddress(i.from), key: senderKey(i.from), subject: normSubject(String(i.subject ?? "")), refs: refsIn(String(i.subject ?? "")), words: subjectWords(String(i.subject ?? "")) }));
  if (!list.length) return {};
  const keys = [...new Set(list.flatMap((i) => [i.key, i.address]).filter((k): k is string => !!k))];
  const subjects = [...new Set(list.map((i) => i.subject).filter((x) => x.length >= 8))];
  const refs = [...new Set(list.flatMap((i) => i.refs))];
  const select = {
    threadId: true,
    from: true,
    subject: true,
    date: true,
    labelIds: true,
    parent: { select: { labelIds: true } },
    placements: { select: { archivedAt: true, lane: { select: { finished: true } } } },
  } as const;
  const words = [...new Set(list.flatMap((i) => i.words))].slice(0, 60);
  const [fromRows, subjectRows, wordRows] = await Promise.all([
    db.email.findMany({
      where: { userId: user.id, OR: keys.map((k) => ({ from: { contains: k, mode: "insensitive" as const } })) },
      orderBy: { date: "desc" },
      take: 3000,
      select,
    }),
    subjects.length || refs.length
      ? db.email.findMany({
          where: { userId: user.id, OR: [...subjects, ...refs].map((x) => ({ subject: { contains: x, mode: "insensitive" as const } })) },
          orderBy: { date: "desc" },
          take: 500,
          select,
        })
      : Promise.resolve([]),
    words.length
      ? db.email.findMany({
          where: { userId: user.id, OR: words.map((w) => ({ subject: { contains: w, mode: "insensitive" as const } })) },
          orderBy: { date: "desc" },
          take: 1500,
          select,
        })
      : Promise.resolve([]),
  ]);
  type Row = { threadId: string; from: string; subject: string; date: Date; labels: string[]; open: boolean };
  const toRow = (r: (typeof fromRows)[number]): Row => ({
    threadId: r.threadId,
    from: r.from,
    subject: r.subject,
    date: r.date,
    labels: [...new Set([...r.labelIds, ...(r.parent?.labelIds ?? [])])].filter((l) => l.startsWith("Label_")),
    open: r.placements.some((p) => !p.archivedAt && !p.lane.finished),
  });
  const senderRows = fromRows.map(toRow).filter((r) => r.labels.length);
  const sameSubject = subjectRows.map(toRow).filter((r) => r.labels.length);

  // Senders the app knows nothing about: where Gmail has their mail filed.
  const known = new Set(senderRows.map((r) => senderAddress(r.from)));
  const unknown = [...new Set(list.map((i) => i.address).filter((a) => a.includes("@") && !known.has(a)))].slice(0, 30);
  if (unknown.length && !user.isDemo) {
    try {
      const { threads } = await listSearches(
        user,
        fromSearches(unknown).map((q) => ({ q: `${q} has:userlabels`, max: 40 })),
      );
      const seen = new Set(senderRows.map((r) => r.threadId));
      for (const t of threads) {
        const labels = t.labelIds.filter((l) => l.startsWith("Label_"));
        if (labels.length && !seen.has(t.threadId))
          senderRows.push({ threadId: t.threadId, from: t.from, subject: t.subject, date: new Date(t.date), labels, open: false });
      }
    } catch (e) {
      console.error("suggestLabels: Gmail lookup failed", e);
    }
  }

  const sameWords = wordRows.map(toRow).filter((r) => r.labels.length).map((r) => ({ ...r, words: new Set(subjectWords(r.subject)) }));
  // Words no filed mail in the app has, on mail nothing else points anywhere:
  // search Gmail's labelled mail for them.
  const unfound = [
    ...new Set(
      list
        .filter((i) => !senderRows.some((r) => senderAddress(r.from) === i.address || (i.key && senderKey(r.from) === i.key)))
        .flatMap((i) => i.words)
        .filter((w) => !sameWords.some((r) => [...r.words].some((x) => alike(x, w)))),
    ),
  ].slice(0, 12);
  if (unfound.length && !user.isDemo) {
    try {
      const { threads } = await listSearches(user, unfound.map((w) => ({ q: `subject:(${w} OR ${w}s) has:userlabels`, max: 20 }))); // Gmail matches whole words only
      for (const t of threads) {
        const labels = t.labelIds.filter((l) => l.startsWith("Label_"));
        if (labels.length) sameWords.push({ threadId: t.threadId, from: t.from, subject: t.subject, date: new Date(t.date), labels, open: false, words: new Set(subjectWords(t.subject)) });
      }
    } catch (e) {
      console.error("suggestLabels: Gmail subject search failed", e);
    }
  }

  const out: Record<string, LabelSuggestion[]> = {};
  for (const item of list) {
    const score = new Map<string, number>();
    const reason = new Map<string, { rank: number; text: string }>();
    const tally = new Map<string, { n: number; last: Date; own: boolean }>();
    const give = (l: string, points: number, rank: number, text: string) => {
      score.set(l, (score.get(l) ?? 0) + points);
      const was = reason.get(l);
      if (!was || rank > was.rank) reason.set(l, { rank, text });
    };
    for (const r of sameSubject) {
      if (r.threadId === item.threadId) continue;
      const ref = item.refs.find((x) => r.subject.toLowerCase().includes(x.toLowerCase()));
      const same = item.subject.length >= 8 && normSubject(r.subject) === item.subject;
      for (const l of r.labels) {
        if (ref) give(l, 4, 4, `Ref ${ref}`);
        else if (same) give(l, 3, 3, "Same subject");
      }
    }
    for (const r of senderRows) {
      if (r.threadId === item.threadId) continue;
      const address = senderAddress(r.from);
      const own = address === item.address;
      if (!own && (!item.key || senderKey(r.from) !== item.key)) continue;
      const age = (Date.now() - r.date.getTime()) / 86_400_000;
      const weight = (own ? 1 : 0.4) * Math.max(0.15, 0.5 ** (age / 60));
      for (const l of r.labels) {
        if (r.open && own) give(l, 1.5, 2, "Open card with them");
        give(l, weight, 0, "");
        const t = tally.get(l) ?? { n: 0, last: r.date, own: false };
        tally.set(l, { n: t.n + 1, last: t.last > r.date ? t.last : r.date, own: t.own || own });
      }
    }
    // A word counts for less the more labels it turns up under; past four it says nothing.
    const byWord = new Map<string, number>();
    const matched = new Map<string, string>();
    for (const word of item.words) {
      const labels = new Set(sameWords.filter((r) => r.threadId !== item.threadId && [...r.words].some((w) => alike(w, word))).flatMap((r) => r.labels));
      if (labels.size > 4) continue;
      for (const l of labels) {
        byWord.set(l, (byWord.get(l) ?? 0) + 1 / labels.size);
        if (!matched.has(l)) matched.set(l, word);
      }
    }
    // Shown as the subject writes it, not cut to its stem.
    const asWritten = (word: string) => item.subject.split(/[^\p{L}\p{N}'’]+/u).find((w) => stem(w) === word) ?? word;
    for (const [l, points] of byWord) give(l, Math.min(2, points), 1, `“${asWritten(matched.get(l)!)}” in subjects there`);
    const ranked = [...score].filter(([, v]) => v >= 0.25).sort((a, b) => b[1] - a[1]).slice(0, 5);
    if (!ranked.length) continue;
    out[item.threadId] = ranked.map(([id]) => {
      const t = tally.get(id);
      const r = reason.get(id);
      const history = t ? `${t.n} from ${t.own ? "them" : item.key}, last ${agoText(t.last)}` : "";
      return { id, why: r && r.rank > 0 ? r.text : history };
    });
  }
  return out;
}

// ---------- pinned labels ----------

// Labels pinned to the top of the sidebar, and the labels on every open card
// (in a status that isn't finished) so the sidebar can count them. `replies`:
// the labels of those with a new reply from someone else, so a label shows it
// has replies waiting without being opened. As fresh as the board's last check.
export async function fetchPins(): Promise<{ pinned: string[]; open: string[][]; replies: string[][] }> {
  const user = await requireUser();
  const seen = { threadId: true, from: true, date: true, lastSeenAt: true, labelIds: true } as const;
  const cards = await db.placement.findMany({
    where: { workspace: { userId: user.id }, lane: { finished: false }, archivedAt: null },
    select: { email: { select: { ...seen, threads: { select: seen } } } },
  });
  const me = user.email.toLowerCase();
  const replied = (t: { threadId: string; from: string; date: Date; lastSeenAt: Date | null }) =>
    !isLocalThread(t.threadId) && !!t.lastSeenAt && t.date.getTime() > t.lastSeenAt.getTime() + 1000 && senderAddress(t.from) !== me;
  const labelsOf = (e: (typeof cards)[number]["email"]) => [...new Set([e.labelIds, ...e.threads.map((t) => t.labelIds)].flat())];
  return {
    pinned: user.pinnedLabels,
    open: cards.map((c) => labelsOf(c.email)),
    replies: cards.filter((c) => replied(c.email) || c.email.threads.some(replied)).map((c) => labelsOf(c.email)),
  };
}

export async function setPinnedLabels(labelIds: string[]) {
  const user = await requireUser();
  const clean = [...new Set(labelIds.filter((id) => typeof id === "string" && id.startsWith("Label_")))].slice(0, 30);
  await db.user.update({ where: { id: user.id }, data: { pinnedLabels: clean } });
}

// ---------- preferences ----------

export async function saveTheme(theme: string) {
  const user = await requireUser();
  if (!isThemeId(theme)) return;
  await db.user.update({ where: { id: user.id }, data: { theme } });
}

// ---------- waiting for a reply ----------

export type Waiting = {
  threadId: string;
  messageId: string;
  subject: string;
  to: string[];
  date: string;
  labelIds: string[]; // the thread's Gmail labels, plus its card's
  cardId: string | null; // the card it's on, to open (a thread added to a card opens that card)
  status: string | null; // its status on the Workspace, if it's in one
  done: boolean; // in a finished status
  messageIds: string[]; // every sent message this stands for (a card's emails show once): "No reply needed" clears them all
  emails: number; // how many of the card's emails are waiting
};

// Sent emails nobody has answered yet, minus the ones marked "No reply needed".
export async function fetchWaiting(): Promise<{ items: Waiting[]; error?: string }> {
  const user = await requireUser();
  try {
    const skip = new Set(user.notWaiting);
    const sent = (await listAwaitingReply(user)).filter((w) => !skip.has(w.messageId));
    // Where each one is on the Workspace: its card's status, done, or not on the board.
    const lane = { select: { lane: { select: { name: true, finished: true } } } } as const;
    const rows = await db.email.findMany({
      where: { userId: user.id, threadId: { in: sent.map((w) => w.threadId) } },
      select: { threadId: true, placements: lane, parent: { select: { threadId: true, labelIds: true, placements: lane } } },
    });
    const byThread = new Map(rows.map((r) => [r.threadId, r]));
    const items = sent.map((w): Waiting => {
      const row = byThread.get(w.threadId);
      const card = row?.parent ?? row;
      const at = card?.placements[0]?.lane;
      const labelIds = [...new Set([...w.labelIds, ...(row?.parent?.labelIds ?? [])])];
      return { ...w, labelIds, cardId: card?.threadId ?? null, status: at?.name ?? null, done: !!at?.finished, messageIds: [w.messageId], emails: 1 };
    });
    // A card with several emails shows once: by the latest message sent on it,
    // standing for the others too. Oldest first, as before.
    const byCard = new Map<string, Waiting>();
    for (const w of items) {
      const key = w.cardId ?? w.threadId;
      const had = byCard.get(key);
      if (!had) byCard.set(key, w);
      else {
        const [older, newer] = had.date <= w.date ? [had, w] : [w, had];
        byCard.set(key, {
          ...newer,
          labelIds: [...new Set([...older.labelIds, ...newer.labelIds])],
          messageIds: [...older.messageIds, ...newer.messageIds],
          emails: older.emails + newer.emails,
        });
      }
    }
    return { items: [...byCard.values()].sort((a, b) => a.date.localeCompare(b.date)) };
  } catch (e) {
    console.error("fetchWaiting failed", e);
    return { items: [], error: mailErrorMessage(e) };
  }
}

// This sent message needs no answer. A later message in the thread is tracked again.
export async function notWaiting(messageId: string | string[]): Promise<{ error?: string }> {
  const user = await requireUser();
  const ids = [messageId].flat();
  if (!ids.length || ids.length > 50 || !ids.every((id) => /^[\w-]{1,64}$/.test(id))) return { error: "That message can't be found." };
  const list = [...new Set([...user.notWaiting, ...ids])].slice(-500);
  await db.user.update({ where: { id: user.id }, data: { notWaiting: list } });
  return {};
}

// Bring sent mail that isn't on the board into the first column, so it can be
// answered there. This only creates the app's own record: Gmail is left alone.
export async function triageWaiting(threadIds: string[]): Promise<{ emails: BoardEmail[]; error?: string }> {
  const user = await requireUser();
  const ids = [...new Set(threadIds)].filter((id) => !isLocalThread(id) && /^[A-Za-z0-9_-]{1,128}$/.test(id));
  if (!ids.length) return { emails: [], error: "That email can't be found." };
  try {
    const live = await summarizeThreads(user, ids);
    if (!live.length) return { emails: [], error: "That email is no longer in Gmail." };
    await Promise.all(live.map((t) => upsertEmail(user.id, t)));
    const emails = await boardEmailsFor(user.id, live);
    revalidateBoards();
    return { emails };
  } catch (e) {
    console.error("triageWaiting failed", e);
    return { emails: [], error: mailErrorMessage(e) };
  }
}

// A card was opened: noted for "Opened today", tickets with no email too (an
// email's own opening is noted when it's read).
// Opened: noted for Today's "Opened today". Not dealt with: a card marked New or
// with a new reply stays so until it's moved, acknowledged or answered.
export async function markOpened(threadId: string): Promise<void> {
  const user = await requireUser();
  await db.email.updateMany({ where: { userId: user.id, threadId }, data: { openedAt: new Date() } });
}

// Cards (with their emails) seen up to their latest message, and no longer New.
// By card row id, or by thread id (a thread stands for its card).
async function markSeen(userId: string, by: { ids?: string[]; threadIds?: string[] }) {
  const rows = by.threadIds?.length
    ? await db.email.findMany({ where: { userId, threadId: { in: by.threadIds } }, select: { id: true, parentId: true } })
    : [];
  const cards = [...new Set([...(by.ids ?? []), ...rows.map((r) => r.parentId ?? r.id)])];
  if (!cards.length) return;
  await db.$executeRaw`UPDATE "Email" SET "lastSeenAt" = "date" WHERE "userId" = ${userId} AND ("id" = ANY(${cards}) OR "parentId" = ANY(${cards}))`;
  await db.placement.updateMany({ where: { emailId: { in: cards }, fresh: true }, data: { fresh: false } });
}

// "Got it": the card's new reply (or its New mark) has been dealt with, without
// moving it or answering. The next reply marks it again.
export async function acknowledgeCard(threadId: string): Promise<void> {
  const user = await requireUser();
  await markSeen(user.id, { threadIds: [threadId] });
  revalidateBoards();
}

// Opened lately, wherever they are (a thread added to a card shows as the card),
// with labels so Today can show just the open label's.
export type RecentOpen = { threadId: string; title: string; from: string; at: string; labelIds: string[] };
export async function fetchRecentlyOpened(): Promise<RecentOpen[]> {
  const user = await requireUser();
  const card = { threadId: true, subject: true, title: true, labelIds: true } as const;
  const rows = await db.email.findMany({
    where: { userId: user.id, openedAt: { not: null } },
    orderBy: { openedAt: "desc" },
    take: 60,
    select: { ...card, from: true, openedAt: true, parent: { select: card } },
  });
  const seen = new Set<string>();
  const out: RecentOpen[] = [];
  for (const r of rows) {
    const c = r.parent ?? r;
    if (seen.has(c.threadId)) continue;
    seen.add(c.threadId);
    out.push({ threadId: c.threadId, title: c.title || c.subject, from: r.from, at: r.openedAt!.toISOString(), labelIds: [...new Set([...r.labelIds, ...c.labelIds])] });
  }
  return out;
}

// ---------- apps connected over MCP ----------

// Settings: disconnect an app (its tokens stop working at once).
export async function revokeMcpGrant(grantId: string) {
  const user = await requireUser();
  await db.oAuthGrant.updateMany({
    where: { id: grantId, userId: user.id },
    data: { revokedAt: new Date(), accessHash: null, refreshHash: null, codeHash: null },
  });
  revalidatePath("/settings");
}

import "server-only";
import { randomUUID } from "crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { addChatToCard, addLink, addNote, addThreadToCard, createTicket, deleteLink, deleteNote, fetchInboxTriage, fetchOffBoardTaskCards, fetchTodayEvents, searchEverything, updateCard, updateNote, updateTask, updateTicket } from "@/app/actions";
import { cardIdByNumber } from "./board";
import { saveBrief, type SavedBrief } from "./brief";
import { db } from "./db";
import { requireUser, runAs } from "./session";
import type { BoardEmail, LaneDTO } from "./types";
import { listLabels } from "./mail";
import { readRules, RULE_NAMES, CHANGE_KIND, type RuleKind } from "./agentRules";
import { BULK_CARDS, BULK_MINUTES, CARRY_HOURS, carriesOver, whyNot } from "./approvalCarry";
import {
  applyChange,
  archiveCard,
  board,
  briefPatchOf,
  cardFor,
  cardLabelIds,
  checkChange,
  describeChange,
  findLabel,
  findList,
  labelNames,
  linkInto,
  listName,
  listOf,
  moveCard,
  note,
  agentActivity,
  relabelCard,
  snapshot,
  splitOff,
  groupUnder,
  NOT_KEPT,
  type Board,
  type Change,
} from "./cardOps";
import { belongsInMargo, caseUrl, margoCases, readCaseUrl } from "./margo";
import { DRAFT_ONLY, isLocalThread } from "./format";
import type { BriefFile, ListChange } from "./briefOps";
import { ownerMatches } from "./owners";
import { chaseList, taskIsMine, taskLate } from "./chase";
import { logChase } from "./chaseSave";
import { dayOf, HOME_ZONE, homeMidnight, plusDays } from "./day";
import { relate, relatedTo, unrelate } from "./relations";
import { parseChat } from "./chatPaste";
import { myAddresses, readSendFrom, sendFromFor, wrongSender } from "./sendFrom";
import { hasInlineReplies, stripQuoted } from "./quoted";
import { expireProposals } from "./staleProposals";
import { getAttachmentBytes, getThread, mailErrorMessage, threadAttachments } from "./mail";
import { attachmentText } from "./attachmentText";
import { agentDraft, cardDrafts } from "./drafts";
import { draftBox } from "./draftBox";
import { appUrl } from "./google";
import { exportName, exportToken, exportUrl } from "./cardExport";

// The board over MCP: the same lists, cards, labels, tasks and notes as the
// page, read and changed through the app's own functions (acting as the user
// whose token it is), so the rules are the page's. Every change is noted on
// the card ("Claude: …").

type Ctx = { userId: string; agent?: string }; // agent: the connected app's name, for "updated by"
const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 1) }] });
const fail = (message: string) => ({ content: [{ type: "text" as const, text: message }], isError: true });

async function numbersToIds(userId: string, refs: string[]): Promise<string[] | string> {
  const ids: string[] = [];
  for (const v of refs) {
    const isNumber = /^#?\d{1,9}$/.test(v.trim());
    const id = isNumber ? await cardIdByNumber(userId, v) : v;
    if (!id) return `No card ${v.trim()}.`;
    ids.push(id);
  }
  return ids;
}

// A card can be given by its number ("#42" or "42") wherever an id goes: turned
// into its id first. (Gmail's ids are 16 characters, so a short number is never one.)
async function byNumber<A,>(userId: string, args: A): Promise<A | string> {
  if (!args || typeof args !== "object") return args;
  const out = { ...args } as Record<string, unknown>;
  for (const key of ["card_id", "into_card_id", "card_a", "card_b"]) {
    const v = out[key];
    if (typeof v !== "string" || !/^#?\d{1,9}$/.test(v.trim())) continue;
    const id = await cardIdByNumber(userId, v);
    if (!id) return `No card ${v.trim()}.`;
    out[key] = id;
  }
  if (Array.isArray(out.card_ids)) {
    const ids = await numbersToIds(userId, out.card_ids as string[]);
    if (typeof ids === "string") return ids;
    out.card_ids = ids;
  }
  return out as unknown as A;
}

// Each tool runs as the token's user; a thrown error comes back as a message.
const as =
  <A,>(ctx: Ctx, run: (args: A) => Promise<ReturnType<typeof ok> | ReturnType<typeof fail>>) =>
  async (args: A) => {
    try {
      const resolved = await byNumber(ctx.userId, args);
      if (typeof resolved === "string") return fail(resolved);
      return await runAs(ctx.userId, () => run(resolved));
    } catch (e) {
      console.error("mcp tool failed", e);
      return fail(e instanceof Error ? e.message : "That didn't work.");
    }
  };


// When they were last chased, and the day to ask again.
const chaseDates = (e: BoardEmail) => ({ last_chased: e.brief.chasedAt?.slice(0, 10) ?? undefined, ask_again: e.brief.chaseAt?.slice(0, 10) ?? undefined });

const caseIds = (e: BoardEmail) => {
  const ids = margoCases(e.links).map((c) => c.caseId);
  return ids.length ? ids : undefined;
};

const summary = (b: Board, e: BoardEmail) => {
  const lane = listOf(b, e.threadId);
  const next = e.tasks.find((t) => !t.done);
  return {
    id: e.threadId,
    number: e.number !== null ? `#${e.number}` : undefined,
    title: e.title,
    kind: e.local && e.threads.every((t) => isLocalThread(t.threadId)) ? "ticket" : "email",
    from: e.from,
    date: e.date,
    list: lane ? listName(b.lanes, lane) : null,
    labels: labelNames(b, cardLabelIds(e)),
    emails: e.threads.filter((t) => !isLocalThread(t.threadId)).length,
    ...needsAction(e),
    // Enough of the brief to sort the board without opening every card.
    where_its_at: e.summary || undefined,
    waiting_on: e.brief.waitingOn || undefined,
    waiting_since: e.brief.waitingOn ? e.brief.waitingSince?.slice(0, 10) : undefined,
    waiting_until: e.brief.waitingUntil?.slice(0, 10) ?? undefined,
    ...chaseDates(e),
    margo_cases: caseIds(e),
    nextTask: next ? { id: next.id, title: next.title, due: next.dueDate, owner: next.owner || undefined } : undefined,
    ...briefAge(e),
  };
};

// The cards related to one (not merged): number, title, list and where each is at.
async function relatedOut(userId: string, cardId: string) {
  const rows = await relatedTo(userId, cardId);
  return rows.length
    ? rows.map((r) => ({ id: r.id, number: r.number !== null ? `#${r.number}` : undefined, title: r.title, state: r.state, list: r.list, where_its_at: r.whereItsAt || undefined, note: r.note || undefined }))
    : undefined;
}

// The address the user sends from for these labels (Settings), and which of their
// messages went from another one.
function senderCheck(b: Pick<Board, "labels" | "user">, labelIds: string[]) {
  const rules = readSendFrom(b.user.sendFrom);
  const right = sendFromFor(labelIds, (id) => b.labels.find((l) => l.id === id)?.name, rules);
  const mine = myAddresses(b.user.email, rules);
  return { send_from: right.length ? right.join(" or ") : undefined, wrong: (m: { from: string; sent?: boolean }) => (wrongSender(m, right, mine) ? { sent_from_wrong_address: true } : {}) };
}

// Changes proposed on a card and waiting for the user.
async function pendingFor(userId: string, cardId: string) {
  await expireProposals(userId, { cardId });
  const rows = await db.changeProposal.findMany({
    where: { userId, status: "pending", email: { threadId: cardId } },
    orderBy: { createdAt: "asc" },
    select: { id: true, summary: true, reason: true, agent: true, createdAt: true },
  });
  return rows.length ? rows.map((r) => ({ id: r.id, change: r.summary, reason: r.reason, by: r.agent, at: r.createdAt.toISOString() })) : undefined;
}

// Emails on a card not sent yet, with where the user checks and sends each.
const draftLink = (cardId: string, draftId: string) => `${appUrl()}/l/INBOX?thread=${encodeURIComponent(cardId)}&draft=${encodeURIComponent(draftId)}`;
async function draftsOut(user: Board["user"], cardId: string) {
  const { drafts } = await cardDrafts(user, cardId).catch(() => ({ drafts: [] }));
  return drafts.length ? drafts.map((d) => ({ draft_id: d.id, version: d.messageId, thread_id: d.threadId, from: d.from, to: d.to, subject: d.subject, snippet: d.snippet, link: draftLink(cardId, d.id) })) : undefined;
}

// What a proposal is about, for a newer one to replace it: moving, archiving
// or linking the card, one label, one task. Adding tasks and brief edits can
// stack, so they never replace each other (null).
function sameAs(c: Change): string | null {
  switch (c.action) {
    case "move":
    case "archive":
    case "link":
      return "place";
    case "add_label":
    case "remove_label":
      return `label:${c.label.trim().toLowerCase()}`;
    case "update_task":
      return `task:${c.task_id}`;
    default:
      return null;
  }
}

// Whether Settings has agents propose this kind of change rather than make it.
// (mcpServer's mustPropose adds the carry-over: see approvalCarry.)
async function ruleSaysPropose(userId: string, kind: RuleKind): Promise<boolean> {
  const u = await db.user.findUnique({ where: { id: userId }, select: { agentRules: true } });
  return readRules(u?.agentRules)[kind] === "propose";
}
const approvalNeeded = async (userId: string, agent: string, kind: RuleKind, example: string) =>
  fail(
    `${RULE_NAMES[kind]} needs the user's approval here (${await whyNot(userId, agent, kind)}): use propose_change with change ${example} and a reason. It's made when they approve it. ` +
      `Once they approve one, you can make that kind of change yourself for ${CARRY_HOURS} hours, up to ${BULK_CARDS} cards in ${BULK_MINUTES} minutes; propose anything bigger in one propose_change call.`,
  );

// Tools that change the board but can be put back (moves, labels, links, archive,
// tasks, notes, the brief). Said outright: MCP treats a tool with no annotations
// as destructive, so Claude apps asked the user before every one of these, even
// in auto mode and with the change allowed in Settings. What agents may do is
// MTE's call (Settings: What agents may do), not the client's.
const CHANGES = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

const OWNER_HELP = 'who does it: "me" (the user), a person or organisation by name, or "agent"';

// What's waiting on the user: a reply not yet dealt with (the user moves the
// card, answers, or acknowledges it), or a card tracked from the Inbox not yet
// looked at. Agents can't clear either.
const needsAction = (e: BoardEmail) => ({ new_reply: e.newReply || undefined, is_new: e.fresh || undefined });

// Where the card is: on the board (in a list), done, archived, or off it.
function stateOf(e: BoardEmail, inList: boolean): string {
  if (inList) return e.done ? "done (still on the board)" : "on the board";
  if (e.done) return "archived (done, off the board)";
  if (e.hidden) return "off the board (filed under its labels)";
  return "not on the board";
}

// How old the brief is, and whether the card moved on since: an email, or a
// task added or ticked, newer than the brief's last change.
const SAME_WORK_MS = 10 * 60_000;
const BRIEF_STALE = "Brief is older than the latest activity — update it.";
const NO_BRIEF = "No brief yet — write one with update_brief.";
function briefAge(e: BoardEmail, now = Date.now()) {
  const at = e.brief.updatedAt ? new Date(e.brief.updatedAt).getTime() : null;
  const times = [
    ...e.threads.filter((t) => !isLocalThread(t.threadId)).map((t) => new Date(t.date).getTime()),
    // Tasks changed along with the brief (within ten minutes) are the same piece of work.
    ...e.activity
      .filter((a) => a.kind === "replied" || ((a.kind === "task" || a.kind === "taskDone") && (at === null || new Date(a.at).getTime() > at + SAME_WORK_MS)))
      .map((a) => new Date(a.at).getTime()),
  ].filter(Number.isFinite);
  const latest = times.length ? Math.max(...times) : null;
  const stale = latest !== null && (at === null || latest > at);
  return {
    brief_updated_at: e.brief.updatedAt,
    brief_age_days: at === null ? null : Math.max(0, Math.floor((now - at) / 86_400_000)),
    ...(stale ? { brief_stale: at === null && !e.summary ? NO_BRIEF : BRIEF_STALE } : {}),
  };
}

// Added to what a change tool answers: the brief may need to follow.
const BRIEF_HINT = { hint: "Remember to update the brief if where it's at has changed." };

// The same, for a note: on a card with a Margo case, the case's facts go there.
const IN_MARGO = "This card has a case in Margo: facts, decisions, risks and incidents belong there, not in notes here.";
const noteHint = (e: BoardEmail) => (margoCases(e.links).length ? { hint: `${BRIEF_HINT.hint} ${IN_MARGO}` } : BRIEF_HINT);

// The notes get_card gives: a card with a long history of them is mostly notes,
// so only the newest few still current, saying how many more there are.
const RECENT_NOTES = 5;
function notesOut(e: BoardEmail, all?: boolean) {
  const recent = all || e.notes.length <= RECENT_NOTES ? e.notes : e.notes.filter((n) => !n.superseded).slice(0, RECENT_NOTES);
  const left = e.notes.length - recent.length;
  return {
    notes: recent.map((n) => ({ id: n.id, at: n.createdAt, text: n.body, ...(n.superseded ? { superseded: true } : {}) })),
    ...(left ? { notes_not_shown: `${left} more (older or superseded): get_card with all_notes true gives them all. Do that before saying something isn't on this card.` } : {}),
  };
}

// The whole brief, as get_card and update_brief give it.
const briefOut = (b: { whereItsAt: string; waitingOn: string; waitingSince: string | null; waitingUntil: string | null; files: { label: string; location: string }[]; updatedAt: string | null; updatedBy: string }) => ({
  where_its_at: b.whereItsAt,
  waiting_on: b.waitingOn || null,
  waiting_since: b.waitingSince?.slice(0, 10) ?? null,
  waiting_until: b.waitingUntil?.slice(0, 10) ?? null,
  files: b.files,
  updated_at: b.updatedAt,
  updated_by: b.updatedBy || null,
});

// What update_brief answers: the parts it was given, as saved, and the wait's
// dates whenever the wait was touched (a new wait clears the day to ask again).
function briefChanged(saved: SavedBrief, args: Record<string, unknown>) {
  const all = briefOut(saved);
  const wait = ["waiting_on", "waiting_since", "waiting_until"].some((k) => args[k] !== undefined);
  const keep = (k: string) => k.startsWith("updated_") || args[k] !== undefined || (wait && k.startsWith("waiting_"));
  return {
    ...Object.fromEntries(Object.entries(all).filter(([k]) => keep(k))),
    ask_again: saved.chaseAt?.slice(0, 10) ?? null,
    last_chased: saved.chasedAt?.slice(0, 10) ?? null,
  };
}

// set/add/remove for the brief's files.
const listChange = <T extends z.ZodTypeAny>(item: T, what: string) =>
  z
    .object({
      set: z.array(item).optional().describe("replace the whole list"),
      add: z.array(item).optional(),
      remove: z.array(z.string()).optional().describe(what),
    })
    .optional();


// A tool's fields, and no others: something it doesn't take (decisions, from an
// old copy of the tool list) is refused, not dropped without a word.
const only = <T extends z.ZodRawShape>(shape: T) =>
  z.object(shape).strict({ message: `${NOT_KEPT} If that isn't what was sent, a field here isn't one this tool takes: refresh the tool list.` });

const textOf = (m: { text: string | null; html: string | null }) =>
  (m.text ?? (m.html ?? "").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " "))
    .replace(/\s+\n/g, "\n")
    .trim();

export function mcpServer(ctx: Ctx) {
  // Every change an agent makes is noted on the card, with the agent's name.
  const log = (userId: string, cardId: string, detail: string) => note(userId, cardId, detail, "mcp", ctx.agent ?? "Agent");
  // Settings says propose, and no recent approval of this kind from this agent carries over.
  const mustPropose = async (userId: string, kind: RuleKind) =>
    (await ruleSaysPropose(userId, kind)) && !(await carriesOver(userId, ctx.agent ?? "Agent", kind));

  const server = new McpServer(
    // Raise the version when the tools change: some clients fetch the list again then.
    { name: "more-than-email", version: "2.1.0" },
    {
      instructions:
        "More Than Email: the user's Gmail as one board. Cards (an email thread, several linked, or a ticket with no email) sit in lists (statuses such as Not started, Active, Waiting, Done; a list can have sections). New mail not on the board yet waits in the Inbox, to be archived under labels or tracked on the board (triage). Labels are Gmail labels, nested with '/'. A card is one piece of work, with one next step. When one has grown into several (it waits on different people for different things, or parts could finish at different times), split_card the pieces off and hold them together with a label: group_cards makes it, under the client's label, and get_board with that label shows them together. link_cards is only for the same piece of work; relate_cards is for a card that bears on another but doesn't belong with it. For a daily summary, or what needs doing or chasing, start with get_today; when the user says they chased someone or heard back, use log_chase. Use get_board or get_triage to find card ids (a card's number, such as #42 or 42, works as its id too), get_card for a card's brief, tasks, notes and emails, read_email for an email's full text. To write an email for the user, use save_draft: it puts a draft on the card, from the card's send_from, for them to check and send. You can't send: give them the link and say which address it's from. Each card has a brief (where it's at, who it's waiting on, files): read it first, with the newest notes, and keep it current with update_brief when things change. Cards with new_reply or is_new need the user's attention. Keep the brief saying what's true now rather than piling up notes; mark a note superseded (update_note) when it no longer holds. After any work on a card (drafting or sending an email, changing a document, making a decision, finishing a task), update that card before you reply to the user: its brief (update_brief: where_its_at, waiting_on, files), and its tasks (tick what's done, add what's next). Add a note only for something worth keeping that the brief, tasks and emails don't show, such as a decision or a point to be careful about on a card with no Margo case: never for an email drafted or sent, or a check that found nothing. Some cards have a case in Margo (margo_cases), PAL's care records app. Margo holds the case: background, full position, decisions, risks, things to watch, incidents, dated events. The card holds the correspondence: emails, who it's waiting on and since when, when to chase, the user's own tasks, and a line or two on where the conversation is. Put each fact in one place only. When news on such a card changes the case, update the case with Margo's save_client_case and tell the user it's waiting there for approval; without Margo's tools, tell them what to add. When a card is about a client and has no margo_cases, look for its case with Margo's list_client_cases and link it with link_margo_case. Leave older notes on a card, such as the one its old decisions and watch points were moved into, until the user asks for them to be moved, and check each is in Margo before taking it off. get_card and get_board say brief_stale when the card has moved on since the brief. If add_task has no owner field or update_brief is missing, your copy of the tool list is out of date: ask the user to refresh it before changing anything. Changes show on the card. The brief, tasks and notes need no approval unless a tool says so. Moving, linking, archiving and relabelling may: then use propose_change with a reason. Once the user approves one, you can make that kind of change yourself for a day without asking again, except a bulk change (more than a few cards at once), which you propose in one propose_change call.",
    },
  );

  const needsApproval = (userId: string, kind: RuleKind, example: string) => approvalNeeded(userId, ctx.agent ?? "Agent", kind, example);

  server.registerTool(
    "get_board",
    {
      title: "Get the board",
      description:
        "Every list in order, with its sections and cards (id, number, title, labels, where it's at, who it's waiting on, first open task). Optionally only cards with a label (or one under it), or with an open task owned by someone.",
      inputSchema: {
        label: z.string().optional().describe('A label name such as "pal/client/JR", to show only its cards'),
        owner: z.string().max(80).optional().describe('"me" for the user\'s tasks, "others" for tasks someone else is doing, or a name'),
      },
      annotations: { readOnlyHint: true },
    },
    as(ctx, async ({ label, owner }: { label?: string; owner?: string }) => {
      const b = await board();
      let byLabel: (e: BoardEmail) => boolean = () => true;
      if (label) {
        const l = findLabel(b, label);
        if (typeof l === "string") return fail(l);
        byLabel = (e) => labelNames(b, cardLabelIds(e)).some((n) => n === l.name || n.startsWith(`${l.name}/`));
      }
      const byOwner = (e: BoardEmail) => !owner || e.tasks.some((t) => !t.done && ownerMatches(owner, t.owner, b.user.name));
      const keep = (e: BoardEmail) => byLabel(e) && byOwner(e);
      const cards = (l: LaneDTO) => l.threadIds.map((t) => b.emails[t]).filter((e): e is BoardEmail => !!e && keep(e)).map((e) => summary(b, e));
      return ok(
        b.lanes
          .filter((l) => !l.parentId)
          .map((l) => ({
            id: l.id,
            name: l.name,
            done: l.finished || undefined,
            cards: cards(l),
            sections: b.lanes.filter((s) => s.parentId === l.id).map((s) => ({ id: s.id, name: s.name, label: s.labelId ? labelNames(b, [s.labelId])[0] : undefined, cards: cards(s) })),
          })),
      );
    }),
  );

  server.registerTool(
    "get_today",
    {
      title: "Get today",
      description:
        "What needs the user today, as the Today panel shows it. chase: other people to follow up (the date it was waiting until or the day to ask again has come, a week has passed with no date, or their task is overdue), longest overdue first. tasks: the user's own, overdue and due today. replies: board cards with a reply not dealt with. new_cards: tracked but not looked at yet. calendar: today's events. Give a label for only that part of the work (events not linked to a card always show). Start here for a daily summary; new mail still to sort is in get_triage.",
      inputSchema: { label: z.string().optional().describe('only cards with this label or one under it, such as "pal"') },
      annotations: { readOnlyHint: true },
    },
    as(ctx, async ({ label }: { label?: string }) => {
      const now = new Date();
      const today = dayOf(now, HOME_ZONE);
      const [b, off, cal] = await Promise.all([
        board(),
        fetchOffBoardTaskCards(),
        fetchTodayEvents(homeMidnight(today).toISOString(), homeMidnight(plusDays(today, 1)).toISOString()),
      ]);
      const only = label ? findLabel(b, label) : null;
      if (typeof only === "string") return fail(only);
      const under = (ids: string[]) => !only || labelNames(b, ids).some((n) => n === only.name || n.startsWith(`${only.name}/`));
      const clock = { today, now, myName: b.user.name };
      const onBoard = b.lanes.filter((l) => !l.finished).flatMap((l) => l.threadIds.flatMap((t) => b.emails[t] ?? [])).filter((e) => under(cardLabelIds(e)));
      const placed = new Set(b.lanes.flatMap((l) => l.threadIds));
      // On the board, then cards off it that still have open tasks (as the Today panel counts them).
      const cards = [...onBoard, ...off.filter((e) => !placed.has(e.threadId) && !e.done && !e.partOf && under(cardLabelIds(e)))];
      const brief = (e: BoardEmail) => {
        const lane = listOf(b, e.threadId);
        return { id: e.threadId, number: e.number !== null ? `#${e.number}` : undefined, title: e.title, list: lane ? listName(b.lanes, lane) : null, labels: labelNames(b, cardLabelIds(e)) };
      };
      const mine = cards
        .flatMap((e) => e.tasks.filter((t) => !t.done && !!t.dueDate && taskIsMine(t, b.user.name)).map((t) => ({ e, t, late: taskLate(t, clock) })))
        .filter(({ t, late }) => late || dayOf(new Date(t.dueDate!), HOME_ZONE) === today)
        .sort((x, y) => x.t.dueDate!.localeCompare(y.t.dueDate!));
      return ok({
        today,
        chase: chaseList(cards, clock).map((x) => ({
          ...brief(x.card),
          who: x.who || undefined,
          why: x.reason,
          waiting_since: x.since ?? undefined,
          last_chased: x.chased ?? undefined,
          their_overdue_tasks: x.tasks.length ? x.tasks.map((t) => ({ id: t.id, title: t.title, due: t.dueDate?.slice(0, 10), owner: t.owner })) : undefined,
          where_its_at: x.card.summary || undefined,
        })),
        tasks: mine.map(({ e, t, late }) => ({ id: t.id, title: t.title, due: t.dueDate, overdue: late || undefined, card: brief(e) })),
        replies: onBoard.filter((e) => e.newReply).map((e) => ({ ...brief(e), from: e.threads[0]?.from ?? e.from, date: e.threads[0]?.date ?? e.date })),
        new_cards: onBoard.filter((e) => e.fresh).map(brief),
        calendar: cal.events.filter((e) => !e.cardId || under(e.labelIds)).map((e) => ({ title: e.title, start: e.start, end: e.end, all_day: e.allDay || undefined, about: e.about, card_id: e.cardId ?? undefined })),
        ...(cal.error ? { calendar_error: cal.error } : {}),
      });
    }),
  );

  server.registerTool(
    "log_chase",
    {
      title: "Log a chase",
      description:
        "Record that the user chased whoever a card is waiting on, or heard back. chased: it leaves the chase list until ask_again. replied: the wait ends and the card is waiting on \"me\"; then update the brief with what they said. Only when the user says it happened (or you did it for them): this doesn't contact anyone.",
      inputSchema: {
        card_id: z.string(),
        outcome: z.enum(["chased", "replied", "later"]).optional().describe("default chased; later: not chased, but leave it until ask_again"),
        ask_again: z.string().optional().describe("YYYY-MM-DD to ask again if there's no answer; a week from today when left out"),
        who: z.string().max(200).optional().describe("who was chased, if not who the card is waiting on"),
        how: z.string().max(150).optional().describe('a few words for the history, such as "rang, left a message"'),
      },
      annotations: CHANGES,
    },
    as(ctx, async (args: { card_id: string; outcome?: "chased" | "replied" | "later"; ask_again?: string; who?: string; how?: string }) => {
      const userId = (await requireUser()).id;
      const e = await cardFor(userId, args.card_id);
      if (typeof e === "string") return fail(e);
      const outcome = args.outcome ?? "chased";
      if (await mustPropose(userId, "brief"))
        return needsApproval(userId, "brief", outcome === "replied" ? '{ "action": "update_brief", "waiting_on": "me", "waiting_until": "" }' : '{ "action": "update_brief", "waiting_until": "YYYY-MM-DD" }');
      const saved = await logChase(userId, e.threadId, { outcome, askAgain: args.ask_again, who: args.who, how: args.how }, ctx.agent ?? "Agent");
      return ok({
        card: e.threadId,
        outcome,
        waiting_on: saved.waitingOn || null,
        ...(outcome !== "replied" ? { ask_again: saved.chaseAt?.slice(0, 10) } : BRIEF_HINT),
      });
    }),
  );

  server.registerTool(
    "get_triage",
    {
      title: "Get triage",
      description: "New mail and tickets not on the board yet (what's still to sort), newest first.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    as(ctx, async () => {
      const b = await board();
      const res = await fetchInboxTriage();
      if (res.error) return fail(res.error);
      const placed = new Set(b.lanes.flatMap((l) => l.threadIds));
      const fresh = res.emails.filter((e) => !e.partOf && !e.done && !e.hidden && !placed.has(e.threadId) && !(e.homeId && e.homeId !== b.ws.id));
      const tickets = b.ticketIds.map((t) => b.emails[t]).filter((e): e is BoardEmail => !!e && !e.hidden && !e.done);
      return ok([...tickets, ...fresh].map((e) => ({ ...summary(b, e), snippet: e.snippet.slice(0, 200) })));
    }),
  );

  server.registerTool(
    "get_card",
    {
      title: "Get a card",
      description:
        "One card in full, brief first (where it's at, who it's waiting on, files), then its web links, its cases in Margo if it has any (margo_cases: Margo holds the case, this card the correspondence), its tasks in order, related cards, its newest notes (all_notes gives every one), emails (newest first, with their attachments' names), chat, proposals waiting for the user, and what agents last did on it. send_from is the address the user sends from for this card: its emails go from that one (save_draft sets it), and say so if one went from another (sent_from_wrong_address). drafts are emails not sent yet.",
      inputSchema: { card_id: z.string(), all_notes: z.boolean().optional().describe("every note, not only the newest few") },
      annotations: { readOnlyHint: true },
    },
    as(ctx, async ({ card_id, all_notes }: { card_id: string; all_notes?: boolean }) => {
      const b = await board();
      const e = await cardFor(b.user.id, card_id);
      if (typeof e === "string") return fail(e);
      const lane = listOf(b, e.threadId);
      const cases = margoCases(e.links);
      const plain = e.links.filter((l) => !cases.some((c) => c.linkId === l.id));
      const sender = senderCheck(b, cardLabelIds(e));
      return ok({
        id: e.threadId,
        number: e.number !== null ? `#${e.number}` : undefined,
        title: e.title,
        kind: e.local && e.threads.every((t) => isLocalThread(t.threadId)) ? "ticket" : "email",
        list: lane ? listName(b.lanes, lane) : null,
        labels: labelNames(b, cardLabelIds(e)),
        state: stateOf(e, !!lane),
        send_from: sender.send_from,
        ...needsAction(e),
        // What's going on: read this first.
        brief: { ...briefOut({ ...e.brief, whereItsAt: e.summary }), ...chaseDates(e) },
        ...briefAge(e),
        margo_cases: cases.length ? cases.map((c) => ({ title: c.title || undefined, resident_id: c.residentId, case_id: c.caseId, url: c.url })) : undefined,
        links: plain.length ? plain.map((l) => ({ title: l.title || undefined, url: l.url })) : undefined,
        tasks: e.tasks.map((t) => ({ id: t.id, title: t.title, done: t.done, due: t.dueDate, owner: t.owner || undefined, notes: t.notes || undefined })),
        related: await relatedOut(b.user.id, e.threadId),
        ...notesOut(e, all_notes),
        threads: await Promise.all(
          e.threads
            .filter((t) => !isLocalThread(t.threadId))
            .map(async (t) => {
              // Its files, so an agent knows they're there (get_attachment reads them).
              const files = await threadAttachments(b.user, t.threadId).catch(() => null);
              return {
                threadId: t.threadId,
                subject: t.subject,
                from: t.from,
                ...sender.wrong(t),
                date: t.date,
                snippet: t.snippet,
                labels: labelNames(b, t.labelIds),
                ...(files?.length ? { attachments: files.map((f) => `${f.name} (${f.size >= 1_048_576 ? `${(f.size / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(f.size / 1024))} KB`})`) } : {}),
              };
            }),
        ),
        chat: e.messages.length ? e.messages.map((m) => ({ id: m.id, from: m.sender, at: m.sentAt, text: m.text })) : undefined,
        drafts: await draftsOut(b.user, e.threadId),
        proposals: await pendingFor(b.user.id, e.threadId),
        agent_activity: await agentActivity(b.user.id, e.threadId),
      });
    }),
  );

  server.registerTool(
    "read_email",
    {
      title: "Read an email thread",
      description:
        "The messages in one email thread (a threadId from get_card or search): sender, recipients, date and text, newest last. Quoted earlier messages are cut from each reply unless full is true, or the sender answered inside the quote (has_inline_replies: the whole message is given); last gives only the newest few. Unsent drafts in it are given apart, as drafts. Reading doesn't mark anything seen or opened.",
      inputSchema: {
        thread_id: z.string(),
        last: z.number().int().min(1).max(100).optional().describe("only the newest this many messages"),
        full: z.boolean().optional().describe("keep each message's quoted history (long)"),
      },
      annotations: { readOnlyHint: true },
    },
    as(ctx, async ({ thread_id, last, full }: { thread_id: string; last?: number; full?: boolean }) => {
      if (isLocalThread(thread_id)) return fail("That's a ticket with no email.");
      const user = await requireUser();
      const thread = await getThread(user, thread_id).catch((e) => {
        throw new Error(mailErrorMessage(e));
      });
      if (!thread) return fail(`No email ${thread_id}.`);
      // Its labels, and its card's.
      const row = await db.email.findUnique({ where: { userId_threadId: { userId: user.id, threadId: thread_id } }, select: { labelIds: true, parent: { select: { labelIds: true } } } });
      const sender = senderCheck({ user, labels: await listLabels(user).catch(() => []) }, [...(row?.labelIds ?? []), ...(row?.parent?.labelIds ?? [])]);
      let msgs = thread.messages.map((m) => {
        const whole = textOf(m);
        const inline = hasInlineReplies(whole);
        const text = full ? whole : stripQuoted(whole);
        return {
          from: m.from,
          ...sender.wrong(m),
          to: m.to,
          date: m.date,
          text: text.length > 20_000 ? `${text.slice(0, 20_000)}… [cut: ${text.length} characters]` : text,
          ...(inline ? { has_inline_replies: true } : {}),
          attachments: m.attachments.length ? m.attachments.map((a) => a.filename) : undefined,
        };
      });
      const total = msgs.length;
      if (last) msgs = msgs.slice(-last);
      // Kept within reach: the oldest go first when it's too long.
      while (msgs.length > 1 && msgs.reduce((n, m) => n + m.text.length, 0) > 60_000) msgs = msgs.slice(1);
      const ids = thread.drafts?.length ? new Map((await draftBox(user).list()).map((d) => [d.messageId, d.id])) : null;
      const drafts = (thread.drafts ?? []).map((m) => ({ draft_id: ids?.get(m.id), version: m.id, from: m.from, to: m.to, text: textOf(m).slice(0, 20_000) }));
      return ok({ subject: thread.subject, send_from: sender.send_from, messages: msgs, ...(drafts.length ? { drafts } : {}), ...(msgs.length < total ? { earlier_not_shown: total - msgs.length } : {}) });
    }),
  );

  server.registerTool(
    "save_draft",
    {
      title: "Write a draft email",
      description:
        "Save an email as a Gmail draft on a card, for the user to check and send themselves (nothing here sends). From is set to the card's send_from, or else the address the user last sent from on the card or its label. That address's Gmail signature is added under the body, so don't write one. For a reply give thread_id (one of the card's threads): recipient and subject follow from it unless given. Without it, it's a new email: give to and subject. To change a draft give draft_id and its version (from get_card or read_email): body replaces only the words above the quoted text, and attachments stay; it's refused if the draft changed since. Answers with the From address and a link to it on the card: give the user both.",
      inputSchema: {
        card_id: z.string(),
        body: z.string().max(100_000).optional().describe("plain text; needed for a new draft"),
        thread_id: z.string().optional().describe("the thread on the card to reply to"),
        to: z.string().max(5_000).optional().describe('addresses, comma-separated: "Sarah Chen <sarah@acme.co>, tom@x.com"'),
        cc: z.string().max(5_000).optional(),
        subject: z.string().max(500).optional().describe("leave out for a reply: a different subject starts a new conversation"),
        draft_id: z.string().optional().describe("change this draft rather than make one"),
        version: z.string().optional().describe("the version of the draft you read"),
      },
      annotations: CHANGES,
    },
    as(ctx, async (a: { card_id: string; body?: string; thread_id?: string; to?: string; cc?: string; subject?: string; draft_id?: string; version?: string }) => {
      const user = await requireUser();
      const e = await cardFor(user.id, a.card_id);
      if (typeof e === "string") return fail(e);
      const res = await agentDraft(
        user,
        { cardId: e.threadId, draftId: a.draft_id, version: a.version, threadId: a.thread_id, to: a.to, cc: a.cc, subject: a.subject, body: a.body },
        async (threadId, subject) => (await addThreadToCard(e.threadId, { threadId, subject, from: user.email, snippet: "", date: new Date().toISOString(), labelIds: [DRAFT_ONLY] })).error,
      );
      if ("error" in res) return fail(res.error);
      await log(user.id, e.threadId, `${a.draft_id ? "changed the draft" : "drafted an email"}: ${res.subject}`);
      const [right] = res.sendFrom;
      return ok({
        draft_id: res.id,
        version: res.version,
        from: res.from || null,
        ...(res.sendFrom.length > 1
          ? { from_note: "This card has more than one address to send from, so the user has to pick one before it can go. Tell them." }
          : !right
            ? { from_note: "Nothing says which address this card sends from, so the draft keeps Gmail's choice. Ask the user to check it." }
            : res.from !== right
            ? { from_note: `The card's mail goes from ${right}, but this draft doesn't, so the user has to pick one before it can go. Tell them.` }
            : {}),
        to: res.to,
        subject: res.subject,
        link: draftLink(e.threadId, res.id),
        sent: false,
        ...(res.warning ? { warning: res.warning } : {}),
        ...BRIEF_HINT,
      });
    }),
  );

  server.registerTool(
    "get_attachment",
    {
      title: "Read an attachment",
      description:
        "The text of a file attached to an email (PDF, Word .docx, Excel and other spreadsheets, .eml, text, CSV, HTML). Give thread_id alone to list the thread's attachments; add name to read one (the newest with that name). A scanned PDF has no text to read.",
      inputSchema: {
        thread_id: z.string().describe("an email thread id, from get_card or search"),
        name: z.string().optional().describe("the attachment's file name, as listed"),
      },
      annotations: { readOnlyHint: true },
    },
    as(ctx, async ({ thread_id, name }: { thread_id: string; name?: string }) => {
      if (isLocalThread(thread_id)) return fail("That's a ticket with no email.");
      const user = await requireUser();
      const thread = await getThread(user, thread_id).catch((e) => {
        throw new Error(mailErrorMessage(e));
      });
      if (!thread) return fail(`No email ${thread_id}.`);
      const files = thread.messages.flatMap((m) => m.attachments.map((a) => ({ messageId: m.id, from: m.from, date: m.date, ...a })));
      if (!name)
        return ok(
          files.length
            ? files.map((f) => ({ name: f.filename, type: f.mimeType, size: f.size, from: f.from, date: f.date }))
            : { attachments: [], note: "No attachments in this thread." },
        );
      const want = name.trim().toLowerCase();
      const f = [...files].reverse().find((x) => x.filename.toLowerCase() === want) ?? [...files].reverse().find((x) => x.filename.toLowerCase().includes(want));
      if (!f) return fail(`No attachment called "${name}". This thread has: ${files.map((x) => x.filename).join(", ") || "none"}.`);
      const bytes = f.attachmentId
        ? await getAttachmentBytes(user, f.messageId, f.attachmentId)
        : Buffer.from(f.url.replace(/^data:[^,]*,/, ""), "base64");
      const res = await attachmentText(bytes, f.filename, f.mimeType);
      return ok({ name: f.filename, type: f.mimeType, from: f.from, date: f.date, kind: res.kind, ...(res.note ? { note: res.note } : {}), text: res.text });
    }),
  );

  server.registerTool(
    "export_card",
    {
      title: "Export a card",
      description:
        "A download link for a whole card, for keeping once it's done: a zip holding a PDF of everything on it (brief, description, tasks, notes, chat, related cards, links, meetings, history, and every email in full) and every file attached to its emails, in an attachments folder. Give the link to the user; it lasts an hour and opens in any browser.",
      inputSchema: { card_id: z.string() },
      annotations: { readOnlyHint: true },
    },
    as(ctx, async ({ card_id }: { card_id: string }) => {
      const b = await board();
      const e = await cardFor(b.user.id, card_id);
      if (typeof e === "string") return fail(e);
      const name = exportName(e.number, e.title);
      const { token, expires } = exportToken(b.user.id, e.threadId);
      // What it will hold, so the agent can say (names and sizes only: cheap).
      const files = (
        await Promise.all(e.threads.filter((t) => !isLocalThread(t.threadId)).map((t) => threadAttachments(b.user, t.threadId).catch(() => [])))
      ).flat();
      const lane = listOf(b, e.threadId);
      const done = e.done || !!lane?.finished;
      return ok({
        download_url: exportUrl(token),
        expires_at: expires.toISOString(),
        file: `${name}.zip`,
        contains: {
          pdf: `${name}.pdf`,
          emails: e.threads.filter((t) => !isLocalThread(t.threadId)).length,
          attachments: files.map((f) => `${f.name} (${f.size >= 1_048_576 ? `${(f.size / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(f.size / 1024))} KB`})`),
        },
        ...(done ? {} : { note: "This card isn't done yet: the export is of it as it stands now." }),
      });
    }),
  );

  server.registerTool(
    "search",
    {
      title: "Search",
      description: "Search cards (titles, notes, tasks) and all Gmail (Gmail search syntax works, e.g. from:, subject:, label:). A card number on its own (#42 or 42) gives just that card, without searching Gmail.",
      inputSchema: { query: z.string().min(1) },
      annotations: { readOnlyHint: true },
    },
    as(ctx, async ({ query }: { query: string }) => {
      const b = await board();
      const res = await searchEverything(query);
      if (res.error && !res.cards.length) return fail(res.error);
      return ok({
        cards: res.cards,
        emails: res.emails.map((e) => ({ ...summary(b, e), onCard: e.partOf ?? undefined, snippet: e.snippet.slice(0, 200) })),
        ...(res.mailSkipped ? { note: "A card number: only that card, Gmail not searched." } : {}),
        ...(res.error ? { mail_error: res.error } : {}),
      });
    }),
  );

  server.registerTool(
    "list_labels",
    { title: "List labels", description: "The user's Gmail labels (nested with '/').", inputSchema: {}, annotations: { readOnlyHint: true } },
    as(ctx, async () => {
      const user = await requireUser();
      return ok((await listLabels(user)).map((l) => l.name).sort((a, b) => a.localeCompare(b)));
    }),
  );

  server.registerTool(
    "move_card",
    {
      title: "Move a card",
      description: 'Put a card in a list (by name, e.g. "Active" or "Waiting › Needs assessment", or id), at the end. "inbox" (or "triage") takes it off the board, back to the Inbox to sort.',
      inputSchema: { card_id: z.string(), list: z.string() },
      annotations: CHANGES,
    },
    as(ctx, async ({ card_id, list }: { card_id: string; list: string }) => {
      const b = await board();
      const e = await cardFor(b.user.id, card_id);
      if (typeof e === "string") return fail(e);
      if (await mustPropose(b.user.id, "move")) return needsApproval(b.user.id, "move", `{ "action": "move", "list": ${JSON.stringify(list)} }`);
      const res = await moveCard(b, e, list);
      if ("error" in res) return fail(res.error);
      if (res.did) await log(b.user.id, e.threadId, res.did);
      return ok(res.ok);
    }),
  );

  server.registerTool(
    "archive_card",
    {
      title: "Archive a card",
      description: "Take a card off the board (kept in Archive). Mail not on the board is archived in Gmail instead (out of the Inbox).",
      inputSchema: { card_id: z.string() },
      annotations: CHANGES, // kept in Archive: it can be brought back
    },
    as(ctx, async ({ card_id }: { card_id: string }) => {
      const b = await board();
      const e = await cardFor(b.user.id, card_id);
      if (typeof e === "string") return fail(e);
      if (await mustPropose(b.user.id, "archive")) return needsApproval(b.user.id, "archive", '{ "action": "archive" }');
      const res = await archiveCard(b, e);
      if ("error" in res) return fail(res.error);
      await log(b.user.id, e.threadId, res.did);
      return ok(res.ok);
    }),
  );

  const relabel = (add: boolean) =>
    as(ctx, async ({ card_id, label }: { card_id: string; label: string }) => {
      const b = await board();
      const e = await cardFor(b.user.id, card_id);
      if (typeof e === "string") return fail(e);
      if (await mustPropose(b.user.id, "relabel"))
        return needsApproval(b.user.id, "relabel", `{ "action": "${add ? "add_label" : "remove_label"}", "label": ${JSON.stringify(label)} }`);
      const res = await relabelCard(b, e, label, add);
      if ("error" in res) return fail(res.error);
      if (res.did) await log(b.user.id, e.threadId, res.did);
      return ok(res.ok);
    });
  server.registerTool(
    "add_label",
    {
      title: "Add a label",
      description: "Give a card a label (in Gmail too: as on the board, this also takes the email out of Gmail's Inbox).",
      inputSchema: { card_id: z.string(), label: z.string().describe('e.g. "pal/client/JR"') },
      annotations: CHANGES,
    },
    relabel(true),
  );
  server.registerTool(
    "remove_label",
    { title: "Remove a label", description: "Take a label off a card (off every email on it, in Gmail too).", inputSchema: { card_id: z.string(), label: z.string() }, annotations: CHANGES },
    relabel(false),
  );

  server.registerTool(
    "add_task",
    {
      title: "Add a task",
      description: "Add a task to the end of a card's ordered task list, optionally due on a date and with an owner.",
      inputSchema: {
        card_id: z.string(),
        title: z.string().min(1),
        due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD"),
        owner: z.string().max(80).optional().describe(OWNER_HELP),
      },
      annotations: CHANGES,
    },
    as(ctx, async ({ card_id, title, due_date, owner }: { card_id: string; title: string; due_date?: string; owner?: string }) => {
      const b = await board();
      const e = await cardFor(b.user.id, card_id);
      if (typeof e === "string") return fail(e);
      if (await mustPropose(b.user.id, "tasks")) return needsApproval(b.user.id, "tasks", `{ "action": "add_task", "title": ${JSON.stringify(title)} }`);
      const res = await applyChange(b, e, { action: "add_task", title, due_date, owner }, ctx.agent ?? "Agent");
      if ("error" in res) return fail(res.error);
      const task = res.ok.task as { owner?: string };
      await log(b.user.id, e.threadId, res.did);
      if (!task.owner) return ok({ card: card_id, task, note: 'No owner was set: say who does it with update_task owner ("me", a name, or "agent").', ...BRIEF_HINT });
      return ok({ card: card_id, task, ...BRIEF_HINT });
    }),
  );

  server.registerTool(
    "update_task",
    {
      title: "Update a task",
      description: "Tick a task done (or not), rename it, change its due date (null clears it) or its owner (\"\" clears it).",
      inputSchema: {
        task_id: z.string(),
        done: z.boolean().optional(),
        title: z.string().min(1).max(300).optional(),
        due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        owner: z.string().max(80).optional().describe(OWNER_HELP),
      },
      annotations: CHANGES,
    },
    as(ctx, async ({ task_id, done, title, due_date, owner }: { task_id: string; done?: boolean; title?: string; due_date?: string | null; owner?: string }) => {
      const user = await requireUser();
      const task = await db.task.findFirst({ where: { id: task_id, userId: user.id }, select: { id: true, title: true, email: { select: { threadId: true } } } });
      if (!task) return fail(`No task ${task_id}.`);
      if (await mustPropose(user.id, "tasks")) return needsApproval(user.id, "tasks", `{ "action": "update_task", "task_id": "${task_id}", ... }`);
      await updateTask(task_id, {
        ...(done !== undefined ? { done } : {}),
        ...(title ? { title } : {}),
        ...(due_date !== undefined ? { dueDate: due_date } : {}),
        ...(owner !== undefined ? { owner } : {}),
      });
      if (task.email) await log(user.id, task.email.threadId, `task ${done === true ? "done" : done === false ? "reopened" : "changed"}: ${title ?? task.title}`);
      return ok({ task: task_id, updated: true, ...BRIEF_HINT });
    }),
  );

  server.registerTool(
    "add_note",
    { title: "Add a note", description: "Add a note to a card: something worth keeping that nothing else on it shows. Not for \"email sent\", \"drafted\" or \"checked, nothing new\".", inputSchema: { card_id: z.string(), text: z.string().min(1) }, annotations: CHANGES },
    as(ctx, async ({ card_id, text }: { card_id: string; text: string }) => {
      const userId = (await requireUser()).id;
      const e = await cardFor(userId, card_id);
      if (typeof e === "string") return fail(e);
      if (await mustPropose(userId, "notes")) return fail("Agents may not add notes here (the user turned it off in Settings).");
      const n = await addNote(snapshot(e), text);
      await log(userId, e.threadId, `note added: ${text.trim().slice(0, 80)}`);
      return ok({ card: card_id, note: n.id, ...noteHint(e) });
    }),
  );

  server.registerTool(
    "update_note",
    {
      title: "Change a note",
      description: "Replace a note's text, or mark it superseded (out of date: kept, but greyed out) when it no longer holds. A note id from get_card.",
      inputSchema: { note_id: z.string(), text: z.string().min(1).optional(), superseded: z.boolean().optional() },
      annotations: CHANGES,
    },
    as(ctx, async ({ note_id, text, superseded }: { note_id: string; text?: string; superseded?: boolean }) => {
      if (text === undefined && superseded === undefined) return fail("Give text, superseded, or both.");
      const user = await requireUser();
      const n = await db.note.findFirst({ where: { id: note_id, email: { userId: user.id } }, select: { email: { select: { threadId: true } } } });
      if (!n) return fail(`No note ${note_id}.`);
      if (await mustPropose(user.id, "notes")) return fail("Agents may not change notes here (the user turned it off in Settings).");
      const res = await updateNote(note_id, text, superseded);
      if (res.error) return fail(res.error);
      await log(user.id, n.email.threadId, text !== undefined ? `note changed: ${text.trim().slice(0, 80)}` : `note marked ${superseded ? "out of date" : "current"}`);
      return ok({ note: note_id, updated: true });
    }),
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description: "Delete a note from a card (a note id from get_card).",
      inputSchema: { note_id: z.string() },
      annotations: { destructiveHint: true },
    },
    as(ctx, async ({ note_id }: { note_id: string }) => {
      const user = await requireUser();
      const n = await db.note.findFirst({ where: { id: note_id, email: { userId: user.id } }, select: { body: true, email: { select: { threadId: true } } } });
      if (!n) return fail(`No note ${note_id}.`);
      if (await mustPropose(user.id, "notes")) return fail("Agents may not change notes here (the user turned it off in Settings).");
      await deleteNote(note_id);
      await log(user.id, n.email.threadId, `note deleted: ${n.body.slice(0, 80)}`);
      return ok({ note: note_id, deleted: true });
    }),
  );

  server.registerTool(
    "update_card",
    {
      title: "Update a card",
      description: "Change a card's title. (summary sets the brief's where_its_at: prefer update_brief.)",
      inputSchema: only({ card_id: z.string(), title: z.string().max(200).optional(), summary: z.string().optional() }),
      annotations: CHANGES,
    },
    as(ctx, async ({ card_id, title, summary: sum }: { card_id: string; title?: string; summary?: string }) => {
      const userId = (await requireUser()).id;
      const e = await cardFor(userId, card_id);
      if (typeof e === "string") return fail(e);
      const refused = sum !== undefined ? belongsInMargo(e, { where_its_at: sum }) : null;
      if (refused) return fail(refused);
      if (e.local && title) await updateTicket(card_id, { subject: title });
      if (!e.local && title !== undefined) await updateCard(card_id, { title });
      if (sum !== undefined) {
        if (await mustPropose(userId, "brief")) return needsApproval(userId, "brief", `{ "action": "update_brief", "where_its_at": ${JSON.stringify(sum)} }`);
        await saveBrief(userId, e.threadId, { whereItsAt: sum }, ctx.agent ?? "Agent");
      }
      await log(userId, card_id, "card details changed");
      return ok({ card: card_id, updated: true });
    }),
  );

  server.registerTool(
    "update_brief",
    {
      title: "Update a card's brief",
      description:
        "Change part of a card's brief; what's left out stays, and only what changed comes back. Text over a limit is refused, never cut (waiting_on 200 characters, where_its_at 5000, or 400 on a card with a case in Margo). files takes set (replace), add, or remove (by label or location). Setting waiting_on starts waiting_since today unless given; \"\" clears it.",
      inputSchema: only({
        card_id: z.string(),
        where_its_at: z.string().optional().describe("the situation now, in a line or two"),
        waiting_on: z.string().optional().describe('who the ball is with: a person, an organisation, or "me"; "" for no one'),
        waiting_since: z.string().optional().describe('YYYY-MM-DD; "" clears it'),
        waiting_until: z.string().optional().describe('YYYY-MM-DD the wait runs to (an appointment, a deadline); "" clears it'),
        files: listChange(z.object({ label: z.string(), location: z.string().describe("Drive path, URL or local path") }), "labels or locations to take off"),
      }),
      annotations: CHANGES,
    },
    as(ctx, async (args: {
      card_id: string;
      where_its_at?: string;
      waiting_on?: string;
      waiting_since?: string;
      waiting_until?: string;
      files?: ListChange<BriefFile>;
    }) => {
      const userId = (await requireUser()).id;
      const e = await cardFor(userId, args.card_id);
      if (typeof e === "string") return fail(e);
      if (await mustPropose(userId, "brief")) return needsApproval(userId, "brief", '{ "action": "update_brief", ... }');
      const { card_id: _card, ...change } = args;
      void _card;
      const refused = belongsInMargo(e, change);
      if (refused) return fail(refused);
      const saved = await saveBrief(userId, e.threadId, briefPatchOf({ action: "update_brief", ...change }), ctx.agent ?? "Agent");
      await log(userId, e.threadId, "brief updated");
      return ok({ card: e.threadId, brief: briefChanged(saved, change) });
    }),
  );

  server.registerTool(
    "link_margo_case",
    {
      title: "Link a Margo case",
      description:
        "Tie a card to the case in Margo it's the correspondence for (or with unlink, untie it). Take both ids from Margo's list_client_cases; a case's sourceReference such as \"Ticket 67\" names its card. A card can have several, one call each. Nothing on the card or in Margo is moved.",
      inputSchema: {
        card_id: z.string(),
        resident_id: z.string().regex(/^[\w-]+$/).describe("the client's id in Margo (residentId)"),
        case_id: z.string().regex(/^[\w-]+$/).describe("the case's id in Margo"),
        title: z.string().max(200).optional().describe("the case's title, as shown on the card"),
        unlink: z.boolean().optional().describe("take the link off the card"),
      },
      annotations: CHANGES,
    },
    as(ctx, async ({ card_id, resident_id, case_id, title, unlink }: { card_id: string; resident_id: string; case_id: string; title?: string; unlink?: boolean }) => {
      const userId = (await requireUser()).id;
      const e = await cardFor(userId, card_id);
      if (typeof e === "string") return fail(e);
      if (await mustPropose(userId, "brief")) return fail("Agents may not change this here (Settings has brief changes wait for approval): give the user the case's address to add with + Margo case on the card.");
      const there = margoCases(e.links).find((c) => c.caseId === case_id);
      if (unlink) {
        if (!there) return fail("That case isn't linked to this card.");
        await deleteLink(there.linkId);
        await log(userId, e.threadId, `Margo case unlinked: ${there.title || case_id}`);
        return ok({ card: e.threadId, unlinked: case_id });
      }
      const url = caseUrl(resident_id, case_id);
      if (!readCaseUrl(url)) return fail("Those ids don't make a Margo case address.");
      const res = await addLink(snapshot(e), url, title ?? there?.title ?? "");
      if (!res.link) return fail(res.error ?? "Couldn't save the link.");
      await log(userId, e.threadId, `Margo case linked: ${res.link.title || case_id}`);
      return ok({ card: e.threadId, margo_case: { title: res.link.title || undefined, resident_id, case_id, url } });
    }),
  );

  const splitShape = {
    into_card_id: z.string().optional().describe("a card already there to move them to; leave out to make a new one"),
    title: z.string().min(1).max(200).optional().describe("the new card's title, when there's no into_card_id"),
    tasks: z.array(z.string()).optional().describe("task ids"),
    notes: z.array(z.string()).optional().describe("note ids"),
    emails: z.array(z.string()).optional().describe("threadIds (not the card's own first email, whose threadId is the card's id)"),
    chat: z.array(z.string()).optional().describe("chat message ids"),
    files: z.array(z.string()).optional().describe("the brief's files, by label or location"),
  };
  const groupShape = {
    label: z.string().min(1).max(200).describe('the label\'s full name, such as "Clients/JR/Moving house": made if it isn\'t there'),
    card_ids: z.array(z.string()).max(50).describe("the cards, by id or number (in propose_change: the others, besides card_id)"),
  };
  // A change an agent can propose, as the matching tool would take it.
  const changeSchema = z.discriminatedUnion("action", [
      z.object({ action: z.literal("move"), list: z.string().describe('a list name, or "inbox" to take it off the board') }),
      z.object({ action: z.literal("archive") }),
      z.object({ action: z.literal("link"), into_card_id: z.string().describe("the card it would join (merged in)") }),
      only({ action: z.literal("split"), ...splitShape }),
      z.object({ action: z.literal("add_label"), label: z.string() }),
      z.object({ action: z.literal("remove_label"), label: z.string() }),
      z.object({ action: z.literal("group"), ...groupShape }),
      z.object({ action: z.literal("add_task"), title: z.string().min(1), due_date: z.string().optional(), owner: z.string().max(80).optional() }),
      z.object({
        action: z.literal("update_task"),
        task_id: z.string(),
        done: z.boolean().optional(),
        title: z.string().optional(),
        due_date: z.string().nullable().optional(),
        owner: z.string().max(80).optional(),
      }),
      only({
        action: z.literal("update_brief"),
        where_its_at: z.string().optional(),
        waiting_on: z.string().optional(),
        waiting_since: z.string().optional(),
        waiting_until: z.string().optional(),
        files: listChange(z.object({ label: z.string(), location: z.string() }), "labels or locations to take off"),
      }),
    ]);

  server.registerTool(
    "propose_change",
    {
      title: "Propose changes",
      description:
        "Ask the user to approve changes: each waits on its card until they approve (it's made then) or reject it. Any you're already allowed to make (Settings, or a recent approval) is made straight away instead, and comes back with status \"made\". Give one change (card_id, change) or several in batch (shown together, to approve all at once). Use whenever a tool says it needs approval.",
      inputSchema: {
        card_id: z.string().optional().describe("the card, for a single change"),
        change: changeSchema.optional().describe("a single change, with its action"),
        batch: z
          .array(z.object({ card_id: z.string(), change: changeSchema, reason: z.string().optional().describe("this one's own reason, if it differs") }))
          .max(50)
          .optional()
          .describe("several changes at once, across cards"),
        reason: z.string().min(1).max(500).describe("why: shown to the user beside the change(s)"),
      },
      annotations: CHANGES,
    },
    as(ctx, async (args: { card_id?: string; change?: Change; batch?: { card_id: string; change: Change; reason?: string }[]; reason: string }) => {
      const b = await board();
      const items = args.batch?.length ? args.batch : args.card_id && args.change ? [{ card_id: args.card_id, change: args.change }] : [];
      if (!items.length) return fail("Give card_id and change, or batch.");
      // Check them all first: none is queued if any couldn't be carried out.
      const ready: { e: BoardEmail; c: Change; reason: string; summary: string; emailId: string }[] = [];
      for (const [i, it] of items.entries()) {
        const where = items.length > 1 ? `Change ${i + 1}: ` : "";
        const cardId = (await cardIdByNumber(b.user.id, it.card_id)) ?? it.card_id;
        const e = await cardFor(b.user.id, cardId);
        if (typeof e === "string") return fail(where + e);
        const others = it.change.action === "group" ? await numbersToIds(b.user.id, it.change.card_ids) : [];
        if (typeof others === "string") return fail(where + others);
        const c = it.change.action === "group" ? { ...it.change, card_ids: others.filter((id) => id !== e.threadId) } : (it.change.action === "link" || it.change.action === "split") && it.change.into_card_id ? { ...it.change, into_card_id: (await cardIdByNumber(b.user.id, it.change.into_card_id)) ?? it.change.into_card_id } : it.change;
        const problem = await checkChange(b, e, c);
        if (problem) return fail(where + problem);
        const task = c.action === "update_task" ? e.tasks.find((t) => t.id === c.task_id) : undefined;
        const row = await db.email.findUniqueOrThrow({ where: { userId_threadId: { userId: b.user.id, threadId: e.threadId } }, select: { id: true } });
        ready.push({ e, c, reason: ("reason" in it && it.reason) || args.reason, summary: describeChange(b, c, task?.title), emailId: row.id });
      }
      // What the user already lets this agent do is made now, not queued: agents
      // propose out of habit. A bulk run still waits when it's only allowed by a
      // recent approval (see approvalCarry).
      const stateCards = new Set(ready.filter((r) => ["move", "merge", "archive", "relabel"].includes(CHANGE_KIND[r.c.action])).flatMap((r) => [r.e.threadId, ...(r.c.action === "group" ? r.c.card_ids : [])])).size;
      const queue: typeof ready = [];
      const out: Record<string, unknown>[] = [];
      for (const r of ready) {
        const kind = CHANGE_KIND[r.c.action];
        const bulk = stateCards > BULK_CARDS && (await ruleSaysPropose(b.user.id, kind));
        if (bulk || (await mustPropose(b.user.id, kind))) {
          queue.push(r);
          continue;
        }
        // Read again: an earlier change in the batch may have altered the card.
        const now = await board();
        const e = await cardFor(now.user.id, r.e.threadId);
        const res = typeof e === "string" ? { error: e } : await applyChange(now, e, r.c, ctx.agent ?? "Agent");
        if ("error" in res) {
          out.push({ card: r.e.threadId, change: r.summary, status: "failed", error: res.error });
          continue;
        }
        if (res.did) await log(b.user.id, r.e.threadId, res.did);
        out.push({ card: r.e.threadId, change: r.summary, status: "made" });
      }
      const batchId = queue.length > 1 ? randomUUID() : null;
      for (const r of queue) {
        // A newer proposal of the same thing on the same card replaces this agent's older one.
        const same = sameAs(r.c);
        if (same) {
          const older = await db.changeProposal.findMany({ where: { userId: b.user.id, emailId: r.emailId, agent: ctx.agent ?? "Agent", status: "pending" }, select: { id: true, change: true } });
          const stale = older.filter((o) => sameAs(o.change as Change) === same).map((o) => o.id);
          if (stale.length) await db.changeProposal.updateMany({ where: { id: { in: stale } }, data: { status: "replaced", decidedAt: new Date() } });
        }
        const p = await db.changeProposal.create({
          data: { userId: b.user.id, emailId: r.emailId, agent: ctx.agent ?? "Agent", change: r.c, summary: r.summary, reason: r.reason.trim().slice(0, 500), batchId },
        });
        await log(b.user.id, r.e.threadId, `proposed: ${r.summary}`);
        out.push({ proposal: p.id, card: r.e.threadId, change: r.summary, kind: CHANGE_KIND[r.c.action], status: "pending" });
      }
      if (out.length === 1) return ok(out[0]);
      const settled = out.filter((o) => o.status !== "pending");
      return ok({ batch: batchId, proposals: out.filter((o) => o.status === "pending"), ...(settled.length ? { made: settled } : {}) });
    }),
  );

  server.registerTool(
    "relate_cards",
    {
      title: "Relate two cards",
      description: "Mark two cards as related, without merging them (link_cards merges): for one that bears on another but isn't part of the same thing (group_cards holds those together). Each then lists the other in get_card.",
      inputSchema: { card_a: z.string(), card_b: z.string(), note: z.string().max(200).optional().describe("how they relate, in a few words") },
      annotations: CHANGES,
    },
    as(ctx, async ({ card_a, card_b, note: how }: { card_a: string; card_b: string; note?: string }) => {
      const user = await requireUser();
      if (await mustPropose(user.id, "relate")) return fail("Agents may not relate cards here (the user turned it off in Settings).");
      const res = await relate(user.id, card_a, card_b, how ?? "");
      if ("error" in res) return fail(res.error);
      await log(user.id, res.a, `related to ${res.b}${how ? `: ${how}` : ""}`);
      return ok({ related: [res.a, res.b] });
    }),
  );

  server.registerTool(
    "unrelate_cards",
    { title: "Unrelate two cards", description: "Undo relate_cards: the two cards no longer list each other.", inputSchema: { card_a: z.string(), card_b: z.string() }, annotations: CHANGES },
    as(ctx, async ({ card_a, card_b }: { card_a: string; card_b: string }) => {
      const user = await requireUser();
      if (await mustPropose(user.id, "relate")) return fail("Agents may not relate cards here (the user turned it off in Settings).");
      const res = await unrelate(user.id, card_a, card_b);
      if ("error" in res) return fail(res.error);
      if (res.removed) await log(user.id, card_a, `no longer related to ${card_b}`);
      return ok({ removed: res.removed });
    }),
  );

  server.registerTool(
    "add_email",
    {
      title: "Add an email to a card",
      description:
        "Put an email thread (a threadId from search or get_triage) onto a card, as one of its emails. Only for an email that isn't a card of its own: for two cards, use relate_cards (kept apart) or link_cards (merged).",
      inputSchema: { card_id: z.string(), thread_id: z.string() },
      annotations: CHANGES,
    },
    as(ctx, async ({ card_id, thread_id }: { card_id: string; thread_id: string }) => {
      const user = await requireUser();
      const e = await cardFor(user.id, card_id);
      if (typeof e === "string") return fail(e);
      if (await mustPropose(user.id, "relate")) return fail("Agents may not add emails to cards here (the user turned it off in Settings).");
      if (thread_id === e.threadId || e.threads.some((t) => t.threadId === thread_id)) return ok({ unchanged: true });
      const existing = await db.email.findUnique({
        where: { userId_threadId: { userId: user.id, threadId: thread_id } },
        select: { parent: { select: { threadId: true } }, workspaceId: true, _count: { select: { placements: true, tasks: true, notes: true } } },
      });
      if (existing?.parent) return fail(`That email is already on card ${existing.parent.threadId}.`);
      if (existing && (existing.workspaceId || existing._count.placements || existing._count.tasks || existing._count.notes))
        return fail("That email is a card of its own: use relate_cards to relate the two cards, or link_cards to merge them.");
      const t = { thread: await getThread(user, thread_id).catch(() => null) };
      const last = t.thread?.messages[t.thread.messages.length - 1];
      if (!t.thread || !last) return fail(`No email ${thread_id}.`);
      const res = await addThreadToCard(e.threadId, {
        threadId: thread_id,
        subject: t.thread.subject,
        from: last.from,
        snippet: (last.text ?? "").replace(/\s+/g, " ").trim().slice(0, 140),
        date: last.date,
      });
      if (res.error) return fail(res.error);
      await log(user.id, e.threadId, `email added: ${t.thread.subject}`);
      return ok({ card: e.threadId, added: thread_id, ...BRIEF_HINT });
    }),
  );

  server.registerTool(
    "add_chat",
    {
      title: "Add WhatsApp messages to a card",
      description:
        "Put WhatsApp messages onto a card, as add_email does an email: text as copied or exported from WhatsApp (\"[03/12/2026, 10:15] Sarah: ...\" lines). Kept in the chat named; the same messages again add nothing new.",
      inputSchema: {
        card_id: z.string(),
        chat_with: z.string().min(1).describe("who the chat is with: a person, or the group's name"),
        text: z.string().min(1),
      },
      annotations: CHANGES,
    },
    as(ctx, async ({ card_id, chat_with, text }: { card_id: string; chat_with: string; text: string }) => {
      const user = await requireUser();
      const e = await cardFor(user.id, card_id);
      if (typeof e === "string") return fail(e);
      if (await mustPropose(user.id, "relate")) return fail("Agents may not add chats to cards here (the user turned it off in Settings).");
      const messages = parseChat(text);
      if (!messages.length) return fail("No messages found in that text.");
      const res = await addChatToCard(e.threadId, chat_with, messages);
      if (res.error) return fail(res.error);
      await log(user.id, e.threadId, `chat added: ${messages.length} message${messages.length === 1 ? "" : "s"} with ${chat_with}`);
      return ok({ card: e.threadId, messages: messages.length, new: res.added });
    }),
  );

  server.registerTool(
    "withdraw_proposal",
    {
      title: "Withdraw a proposal",
      description: "Take back one of your own proposals that's still waiting (it went stale, or was wrong). A proposal id from propose_change or get_card.",
      inputSchema: { proposal_id: z.string() },
      annotations: CHANGES,
    },
    as(ctx, async ({ proposal_id }: { proposal_id: string }) => {
      const user = await requireUser();
      const p = await db.changeProposal.findFirst({ where: { id: proposal_id, userId: user.id }, include: { email: { select: { threadId: true } } } });
      if (!p) return fail(`No proposal ${proposal_id}.`);
      if (p.status !== "pending") return fail(`That proposal is already ${p.status}.`);
      if (p.agent !== (ctx.agent ?? "Agent")) return fail(`That's ${p.agent}'s proposal: only it can withdraw it.`);
      await db.changeProposal.update({ where: { id: p.id }, data: { status: "withdrawn", decidedAt: new Date() } });
      await log(user.id, p.email.threadId, `withdrew: ${p.summary}`);
      return ok({ proposal: p.id, status: "withdrawn" });
    }),
  );

  server.registerTool(
    "create_ticket",
    {
      title: "Create a ticket",
      description: "A new card with no email: in a list, or at the top of the first list if none is given; optionally with a label and a first note (description).",
      inputSchema: { title: z.string().min(1).max(200), list: z.string().optional(), label: z.string().optional(), description: z.string().optional() },
      annotations: CHANGES,
    },
    as(ctx, async ({ title, list, label, description }: { title: string; list?: string; label?: string; description?: string }) => {
      const b = await board();
      const to = list ? findList(b, list) : null;
      if (typeof to === "string") return fail(to);
      const l = label ? findLabel(b, label) : null;
      if (typeof l === "string") return fail(l);
      const card = await createTicket(b.ws.id, title.trim(), l?.id, to ? { laneId: to.id } : {});
      if (description?.trim()) await addNote(snapshot(card), description);
      await log(b.user.id, card.threadId, "ticket created");
      return ok({ card: card.threadId, list: to ? listName(b.lanes, to) : "first list", label: l?.name });
    }),
  );

  server.registerTool(
    "link_cards",
    {
      title: "Link cards",
      description: "Put one card (or email) into another, when both are the same piece of work (group_cards for separate pieces that belong together): its emails, tasks and notes join that card, which keeps its own list (or takes this one's if it had none).",
      inputSchema: { card_id: z.string().describe("the card that goes in"), into_card_id: z.string().describe("the card it joins") },
      annotations: CHANGES,
    },
    as(ctx, async ({ card_id, into_card_id }: { card_id: string; into_card_id: string }) => {
      const userId = (await requireUser()).id;
      const e = await cardFor(userId, card_id);
      if (typeof e === "string") return fail(e);
      if (await mustPropose(userId, "merge")) return needsApproval(userId, "merge", `{ "action": "link", "into_card_id": ${JSON.stringify(into_card_id)} }`);
      const res = await linkInto(userId, e, into_card_id);
      if ("error" in res) return fail(res.error);
      await log(userId, String(res.ok.into), `linked in: ${e.title}`);
      return ok({ ...res.ok, ...BRIEF_HINT });
    }),
  );

  server.registerTool(
    "split_card",
    {
      title: "Split a card",
      description:
        "Move chosen tasks, notes, emails, chat messages and files off a card, to a new card (give title) or another one (into_card_id). They're moved, not copied, and the two cards are related. To hold the pieces together, group_cards after. A new card gets this one's labels and sits beside it in its list. All of it moves or none does. Then update both briefs.",
      inputSchema: only({ card_id: z.string(), ...splitShape }),
      annotations: CHANGES,
    },
    as(ctx, async ({ card_id, ...what }: { card_id: string } & Omit<Extract<Change, { action: "split" }>, "action">) => {
      const b = await board();
      const e = await cardFor(b.user.id, card_id);
      if (typeof e === "string") return fail(e);
      const c = { action: "split" as const, ...what };
      const problem = await checkChange(b, e, c);
      if (problem) return fail(problem);
      if (await mustPropose(b.user.id, "merge")) return needsApproval(b.user.id, "merge", JSON.stringify(c));
      const res = await splitOff(b, e, c, ctx.agent ?? "Agent");
      return "error" in res ? fail(res.error) : ok({ ...res.ok, ...BRIEF_HINT });
    }),
  );

  server.registerTool(
    "group_cards",
    {
      title: "Group cards under a label",
      description:
        "Hold several cards together under one label, made if it isn't there: for work that has grown from one card into several, or to add cards to such a group later. Name it for the whole thing, inside the client's or subject's label (\"Clients/JR/Moving house\"). It takes the place of the labels above it on each card (their boards still show the card); other labels stay, and nothing moves list. All of them change or none does.",
      inputSchema: groupShape,
      annotations: CHANGES,
    },
    as(ctx, async ({ label, card_ids }: { label: string; card_ids: string[] }) => {
      const b = await board();
      const ids = [...new Set(card_ids)];
      if (!ids.length) return fail("Give the cards to group.");
      const e = await cardFor(b.user.id, ids[0]);
      if (typeof e === "string") return fail(e);
      const c = { action: "group" as const, label, card_ids: ids.slice(1) };
      const problem = await checkChange(b, e, c);
      if (problem) return fail(problem);
      // More than a few at once is a bulk change: a recent approval doesn't cover it.
      const bulk = ids.length > BULK_CARDS && (await ruleSaysPropose(b.user.id, "relabel"));
      if (bulk || (await mustPropose(b.user.id, "relabel"))) return needsApproval(b.user.id, "relabel", `${JSON.stringify(c)} on card_id ${JSON.stringify(ids[0])}`);
      const res = await groupUnder(b, ids, label, ctx.agent ?? "Agent");
      return "error" in res ? fail(res.error) : ok(res.ok);
    }),
  );

  return server;
}

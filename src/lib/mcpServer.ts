import "server-only";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  addNote,
  addTask,
  archiveDoneCards,
  archiveThreads,
  arrangeEmails,
  createTicket,
  fetchInboxTriage,
  fetchThread,
  linkCards,
  searchEverything,
  setEmailLabels,
  updateCard,
  updateTask,
  updateTicket,
} from "@/app/actions";
import { boardEmailsFor, cardIdByNumber, ensureMainWorkflow, loadWorkspace } from "./board";
import { saveBrief } from "./brief";
import { db } from "./db";
import { listLabels, type MailLabel } from "./mail";
import { requireUser, runAs } from "./session";
import type { BoardEmail, LaneDTO, ThreadSnapshot } from "./types";
import { isLocalThread } from "./format";
import type { BriefFile, ListChange } from "./briefOps";
import { ownerMatches } from "./owners";

// The board over MCP: the same lists, cards, labels, tasks and notes as the
// page, read and changed through the app's own functions (acting as the user
// whose token it is), so the rules are the page's. Every change is noted on
// the card ("Claude: …").

type Ctx = { userId: string; agent?: string }; // agent: the connected app's name, for "updated by"
const ok = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 1) }] });
const fail = (message: string) => ({ content: [{ type: "text" as const, text: message }], isError: true });

// A card can be given by its number ("#42") wherever an id goes: turned into its id first.
async function byNumber<A,>(userId: string, args: A): Promise<A | string> {
  if (!args || typeof args !== "object") return args;
  const out = { ...args } as Record<string, unknown>;
  for (const key of ["card_id", "into_card_id"]) {
    const v = out[key];
    if (typeof v !== "string" || !/^#\d+$/.test(v.trim())) continue;
    const id = await cardIdByNumber(userId, v);
    if (!id) return `No card ${v.trim()}.`;
    out[key] = id;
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

const snapshot = (e: BoardEmail): ThreadSnapshot => ({ threadId: e.threadId, subject: e.subject, from: e.from, snippet: e.snippet, date: e.date, labelIds: e.labelIds });
const cardLabelIds = (e: BoardEmail) => [...new Set([e.labelIds, ...e.threads.map((t) => t.labelIds)].flat())];

async function board() {
  const user = await requireUser();
  const ws = await ensureMainWorkflow(user);
  const { workspace, emails } = await loadWorkspace(user.id, ws.id);
  const labels = await listLabels(user).catch(() => [] as MailLabel[]);
  return { user, ws, lanes: workspace.lanes, emails, ticketIds: workspace.ticketIds, labels };
}
type Board = Awaited<ReturnType<typeof board>>;

const labelNames = (b: Pick<Board, "labels">, ids: string[]) =>
  ids.flatMap((id) => {
    const l = b.labels.find((x) => x.id === id);
    return l ? [l.name] : id === "INBOX" ? ["Inbox"] : id === "STARRED" ? ["Starred"] : [];
  });

// A list's name as shown: a section is "Waiting › Needs assessment".
const listName = (lanes: LaneDTO[], l: LaneDTO) => {
  const parent = l.parentId ? lanes.find((x) => x.id === l.parentId) : null;
  return parent ? `${parent.name} › ${l.name}` : l.name;
};
const listOf = (b: Pick<Board, "lanes">, cardId: string) => b.lanes.find((l) => l.threadIds.includes(cardId));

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
    newReply: e.newReply || undefined,
    // Enough of the brief to sort the board without opening every card.
    where_its_at: e.summary || undefined,
    waiting_on: e.brief.waitingOn ? { who: e.brief.waitingOn, since: e.brief.waitingSince?.slice(0, 10) } : undefined,
    nextTask: next ? { id: next.id, title: next.title, due: next.dueDate, owner: next.owner || undefined } : undefined,
  };
};

const OWNER_HELP = 'who does it: "me" (the user), a person or organisation by name, or "agent"';

// The whole brief, as get_card and update_brief give it.
const briefOut = (b: { whereItsAt: string; waitingOn: string; waitingSince: string | null; decisions: string[]; watch: string[]; files: { label: string; location: string }[]; updatedAt: string | null; updatedBy: string }) => ({
  where_its_at: b.whereItsAt,
  waiting_on: b.waitingOn || null,
  waiting_since: b.waitingSince?.slice(0, 10) ?? null,
  decisions: b.decisions,
  watch: b.watch,
  files: b.files,
  updated_at: b.updatedAt,
  updated_by: b.updatedBy || null,
});

// set/add/remove for one of the brief's lists.
const listChange = <T extends z.ZodTypeAny>(item: T, what: string) =>
  z
    .object({
      set: z.array(item).optional().describe("replace the whole list"),
      add: z.array(item).optional(),
      remove: z.array(z.string()).optional().describe(what),
    })
    .optional();

// A list by id, its name, or "List › Section".
function findList(b: Board, name: string): LaneDTO | string {
  const want = name.trim().toLowerCase().replace(/\s*(›|>|\/)\s*/g, " › ");
  const hit = b.lanes.find((l) => l.id === name) ?? b.lanes.find((l) => listName(b.lanes, l).toLowerCase() === want);
  if (hit) return hit;
  const byOwn = b.lanes.filter((l) => l.name.toLowerCase() === want);
  if (byOwn.length === 1) return byOwn[0];
  return `No list called "${name}". Lists: ${b.lanes.map((l) => listName(b.lanes, l)).join(", ")}.`;
}

// A label by id or its name ("pal/client/JR", "pal › client › JR").
function findLabel(b: Pick<Board, "labels">, name: string): MailLabel | string {
  const want = name.trim().replace(/\s*(›|>)\s*/g, "/").toLowerCase();
  const hit = b.labels.find((l) => l.id === name || l.name.toLowerCase() === want);
  return hit ?? `No label called "${name}". Use list_labels to see them.`;
}

async function cardFor(userId: string, cardId: string): Promise<BoardEmail | string> {
  const [e] = await boardEmailsFor(userId, [], [cardId]);
  if (!e) return `No card ${cardId}.`;
  if (e.partOf) return `${cardId} is an email on card ${e.partOf}: use that card.`;
  return e;
}

async function note(userId: string, cardId: string, detail: string) {
  const row = await db.email.findUnique({ where: { userId_threadId: { userId, threadId: cardId } }, select: { id: true } });
  if (row) await db.activity.create({ data: { userId, emailId: row.id, kind: "mcp", detail: detail.slice(0, 120) } });
}

const textOf = (m: { text: string | null; html: string | null }) =>
  (m.text ?? (m.html ?? "").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " "))
    .replace(/\s+\n/g, "\n")
    .trim();

export function mcpServer(ctx: Ctx) {
  const server = new McpServer(
    { name: "more-than-email", version: "1.0.0" },
    {
      instructions:
        "More Than Email: the user's Gmail as one board. Cards (an email thread, several linked, or a ticket with no email) sit in lists (statuses such as Not started, Active, Waiting, Paused, Done; a list can have sections). New mail not on the board yet waits in the Inbox, to be archived under labels or tracked on the board (triage). Labels are Gmail labels, nested with '/'. Use get_board or get_triage to find card ids (a card's number, such as #42, works as its id too), get_card for a card's brief, tasks, notes and emails, read_email for an email's full text. Each card has a brief (where it's at, who it's waiting on, decisions, things to watch, files): read it first, and keep it current with update_brief when things change. Changes show on the card. Ask the user before moving, archiving, linking or relabelling unless they asked for it.",
    },
  );

  server.registerTool(
    "get_board",
    {
      title: "Get the board",
      description:
        "Every list in order, with its sections and cards (id, number, title, labels, where it's at, who it's waiting on, first open task). Optionally only cards with a label (or one under it), or with an open task owned by someone.",
      inputSchema: {
        label: z.string().optional().describe('A label name such as "pal/client/JR", to show only its cards'),
        owner: z.string().optional().describe('"me" for the user\'s tasks, "others" for tasks someone else is doing, or a name'),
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
      description: "One card in full, brief first (where it's at, who it's waiting on, decisions, things to watch, files), then its tasks in order, notes, emails (newest first), chat and history.",
      inputSchema: { card_id: z.string() },
      annotations: { readOnlyHint: true },
    },
    as(ctx, async ({ card_id }: { card_id: string }) => {
      const b = await board();
      const e = await cardFor(b.user.id, card_id);
      if (typeof e === "string") return fail(e);
      const lane = listOf(b, e.threadId);
      return ok({
        id: e.threadId,
        number: e.number !== null ? `#${e.number}` : undefined,
        title: e.title,
        kind: e.local && e.threads.every((t) => isLocalThread(t.threadId)) ? "ticket" : "email",
        list: lane ? listName(b.lanes, lane) : null,
        labels: labelNames(b, cardLabelIds(e)),
        newReply: e.newReply || undefined, // a reply not yet dealt with (moved, acknowledged or answered)
        // What's going on: read this first.
        brief: briefOut({ ...e.brief, whereItsAt: e.summary }),
        description: e.local ? e.snippet : undefined,
        tasks: e.tasks.map((t) => ({ id: t.id, title: t.title, done: t.done, due: t.dueDate, owner: t.owner || undefined, notes: t.notes || undefined })),
        notes: e.notes.map((n) => ({ at: n.createdAt, text: n.body })),
        threads: e.threads
          .filter((t) => !isLocalThread(t.threadId))
          .map((t) => ({ threadId: t.threadId, subject: t.subject, from: t.from, date: t.date, snippet: t.snippet, labels: labelNames(b, t.labelIds) })),
        chat: e.messages.length ? e.messages.map((m) => ({ from: m.sender, at: m.sentAt, text: m.text })) : undefined,
        history: e.activity.map((a) => ({ kind: a.kind, detail: a.detail, at: a.at })),
      });
    }),
  );

  server.registerTool(
    "read_email",
    {
      title: "Read an email thread",
      description: "Every message in one email thread (a threadId from get_card or search): sender, recipients, date and text.",
      inputSchema: { thread_id: z.string() },
      annotations: { readOnlyHint: true },
    },
    as(ctx, async ({ thread_id }: { thread_id: string }) => {
      const res = await fetchThread(thread_id);
      if (res.error || !res.thread) return fail(res.error ?? "That's a ticket with no email.");
      return ok({
        subject: res.thread.subject,
        messages: res.thread.messages.map((m) => ({
          from: m.from,
          to: m.to,
          date: m.date,
          text: textOf(m).slice(0, 20_000),
          attachments: m.attachments.length ? m.attachments.map((a) => a.filename) : undefined,
        })),
      });
    }),
  );

  server.registerTool(
    "search",
    {
      title: "Search",
      description: "Search cards (titles, notes, tasks) and all Gmail (Gmail search syntax works, e.g. from:, subject:, label:).",
      inputSchema: { query: z.string().min(1) },
      annotations: { readOnlyHint: true },
    },
    as(ctx, async ({ query }: { query: string }) => {
      const b = await board();
      const res = await searchEverything(query);
      if (res.error) return fail(res.error);
      return ok({
        cards: res.cards,
        emails: res.emails.map((e) => ({ ...summary(b, e), onCard: e.partOf ?? undefined, snippet: e.snippet.slice(0, 200) })),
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
    },
    as(ctx, async ({ card_id, list }: { card_id: string; list: string }) => {
      const b = await board();
      const e = await cardFor(b.user.id, card_id);
      if (typeof e === "string") return fail(e);
      const from = listOf(b, card_id);
      const toTriage = /^(inbox|triage|unsorted|off board|none)$/i.test(list.trim());
      const to = toTriage ? null : findList(b, list);
      if (typeof to === "string") return fail(to);
      if (to && from?.id === to.id) return ok({ unchanged: true, list: listName(b.lanes, to) });
      const lanes = [
        ...(from ? [{ laneId: from.id, threadIds: from.threadIds.filter((t) => t !== card_id) }] : []),
        ...(to ? [{ laneId: to.id, threadIds: [...to.threadIds.filter((t) => t !== card_id), card_id] }] : []),
      ];
      await arrangeEmails(b.ws.id, { lanes, unsorted: to ? [] : [card_id], snapshots: to ? [snapshot(e)] : [] });
      // Back to sort: back in Gmail's Inbox, as the board does it.
      if (!to && !e.local && !e.labelIds.includes("INBOX")) await setEmailLabels(card_id, ["INBOX"], []);
      const where = to ? listName(b.lanes, to) : "the Inbox";
      await note(b.user.id, card_id, `moved to ${where}`);
      return ok({ moved: card_id, list: where });
    }),
  );

  server.registerTool(
    "archive_card",
    {
      title: "Archive a card",
      description: "Take a card off the board (kept in Archive). Mail not on the board is archived in Gmail instead (out of the Inbox).",
      inputSchema: { card_id: z.string() },
      annotations: { destructiveHint: true },
    },
    as(ctx, async ({ card_id }: { card_id: string }) => {
      const b = await board();
      const e = await cardFor(b.user.id, card_id);
      if (typeof e === "string") return fail(e);
      const lane = listOf(b, card_id);
      if (lane) await archiveDoneCards(lane.id, [card_id]);
      else if (e.local) return fail("A ticket not in a list can't be archived: move it to a list first.");
      else {
        const res = await archiveThreads([card_id]);
        if (res.error) return fail(res.error);
      }
      await note(b.user.id, card_id, lane ? `archived from ${listName(b.lanes, lane)}` : "archived in Gmail");
      return ok({ archived: card_id });
    }),
  );

  const relabel = (add: boolean) =>
    as(ctx, async ({ card_id, label }: { card_id: string; label: string }) => {
      const b = await board();
      const e = await cardFor(b.user.id, card_id);
      if (typeof e === "string") return fail(e);
      const l = findLabel(b, label);
      if (typeof l === "string") return fail(l);
      if (add) {
        const res = await setEmailLabels(card_id, [l.id], []);
        if (res.error) return fail(res.error);
      } else {
        // Off every email on the card that has it, or the card would still carry it.
        const carrying = [e.threadId, ...e.threads.map((t) => t.threadId)].filter(
          (t, i, all) => all.indexOf(t) === i && (t === e.threadId ? e.labelIds : (e.threads.find((x) => x.threadId === t)?.labelIds ?? [])).includes(l.id),
        );
        if (!carrying.length) return ok({ unchanged: true });
        for (const t of carrying) {
          const res = await setEmailLabels(t, [], [l.id]);
          if (res.error) return fail(res.error);
        }
      }
      await note(b.user.id, card_id, `${add ? "label added" : "label removed"}: ${l.name}`);
      return ok({ card: card_id, [add ? "added" : "removed"]: l.name });
    });
  server.registerTool(
    "add_label",
    {
      title: "Add a label",
      description: "Give a card a label (in Gmail too: as on the board, this also takes the email out of Gmail's Inbox).",
      inputSchema: { card_id: z.string(), label: z.string().describe('e.g. "pal/client/JR"') },
    },
    relabel(true),
  );
  server.registerTool(
    "remove_label",
    { title: "Remove a label", description: "Take a label off a card (off every email on it, in Gmail too).", inputSchema: { card_id: z.string(), label: z.string() } },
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
        owner: z.string().optional().describe(OWNER_HELP),
      },
    },
    as(ctx, async ({ card_id, title, due_date, owner }: { card_id: string; title: string; due_date?: string; owner?: string }) => {
      const userId = (await requireUser()).id;
      const e = await cardFor(userId, card_id);
      if (typeof e === "string") return fail(e);
      const task = await addTask(snapshot(e), title.trim(), due_date ?? null, false, false, owner ?? "");
      return ok({ card: card_id, task });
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
        title: z.string().min(1).optional(),
        due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        owner: z.string().optional().describe(OWNER_HELP),
      },
    },
    as(ctx, async ({ task_id, done, title, due_date, owner }: { task_id: string; done?: boolean; title?: string; due_date?: string | null; owner?: string }) => {
      const user = await requireUser();
      const task = await db.task.findFirst({ where: { id: task_id, userId: user.id }, select: { id: true, title: true, email: { select: { threadId: true } } } });
      if (!task) return fail(`No task ${task_id}.`);
      await updateTask(task_id, {
        ...(done !== undefined ? { done } : {}),
        ...(title ? { title } : {}),
        ...(due_date !== undefined ? { dueDate: due_date } : {}),
        ...(owner !== undefined ? { owner } : {}),
      });
      if (task.email && (title || due_date !== undefined || owner !== undefined)) await note(user.id, task.email.threadId, `task changed: ${title ?? task.title}`);
      return ok({ task: task_id, updated: true });
    }),
  );

  server.registerTool(
    "add_note",
    { title: "Add a note", description: "Add a note to a card.", inputSchema: { card_id: z.string(), text: z.string().min(1) } },
    as(ctx, async ({ card_id, text }: { card_id: string; text: string }) => {
      const userId = (await requireUser()).id;
      const e = await cardFor(userId, card_id);
      if (typeof e === "string") return fail(e);
      const n = await addNote(snapshot(e), text);
      return ok({ card: card_id, note: n.id });
    }),
  );

  server.registerTool(
    "update_card",
    {
      title: "Update a card",
      description: "Change a card's title, or a ticket's description. (summary sets the brief's where_its_at: prefer update_brief.)",
      inputSchema: { card_id: z.string(), title: z.string().optional(), summary: z.string().optional(), description: z.string().optional() },
    },
    as(ctx, async ({ card_id, title, summary: sum, description }: { card_id: string; title?: string; summary?: string; description?: string }) => {
      const userId = (await requireUser()).id;
      const e = await cardFor(userId, card_id);
      if (typeof e === "string") return fail(e);
      if (e.local && (title || description !== undefined)) await updateTicket(card_id, { ...(title ? { subject: title } : {}), ...(description !== undefined ? { snippet: description } : {}) });
      if (!e.local && title !== undefined) await updateCard(card_id, { title });
      if (sum !== undefined) await saveBrief(userId, e.threadId, { whereItsAt: sum }, ctx.agent ?? "Agent");
      await note(userId, card_id, "card details changed");
      return ok({ card: card_id, updated: true });
    }),
  );

  server.registerTool(
    "update_brief",
    {
      title: "Update a card's brief",
      description:
        "Change part of a card's brief; what's left out stays. Lists (decisions, watch, files) take set (replace), add, or remove (by text; a file by its label or location). Setting waiting_on starts waiting_since today unless given; \"\" clears it.",
      inputSchema: {
        card_id: z.string(),
        where_its_at: z.string().optional().describe("the situation now, in a line or two"),
        waiting_on: z.string().optional().describe('who the ball is with: a person, an organisation, or "me"; "" for no one'),
        waiting_since: z.string().optional().describe('YYYY-MM-DD; "" clears it'),
        decisions: listChange(z.string(), "the decisions to take off"),
        watch: listChange(z.string(), "the items to take off"),
        files: listChange(z.object({ label: z.string(), location: z.string().describe("Drive path, URL or local path") }), "labels or locations to take off"),
      },
    },
    as(ctx, async (args: {
      card_id: string;
      where_its_at?: string;
      waiting_on?: string;
      waiting_since?: string;
      decisions?: ListChange<string>;
      watch?: ListChange<string>;
      files?: ListChange<BriefFile>;
    }) => {
      const userId = (await requireUser()).id;
      const e = await cardFor(userId, args.card_id);
      if (typeof e === "string") return fail(e);
      const saved = await saveBrief(
        userId,
        e.threadId,
        {
          whereItsAt: args.where_its_at,
          waitingOn: args.waiting_on,
          waitingSince: args.waiting_since === undefined ? undefined : args.waiting_since || null,
          decisions: args.decisions,
          watch: args.watch,
          files: args.files,
        },
        ctx.agent ?? "Agent",
      );
      await note(userId, e.threadId, "brief updated");
      return ok({ card: e.threadId, brief: briefOut(saved) });
    }),
  );

  server.registerTool(
    "create_ticket",
    {
      title: "Create a ticket",
      description: "A new card with no email: in a list, or at the top of the first list if none is given; optionally with a label and a description.",
      inputSchema: { title: z.string().min(1), list: z.string().optional(), label: z.string().optional(), description: z.string().optional() },
    },
    as(ctx, async ({ title, list, label, description }: { title: string; list?: string; label?: string; description?: string }) => {
      const b = await board();
      const to = list ? findList(b, list) : null;
      if (typeof to === "string") return fail(to);
      const l = label ? findLabel(b, label) : null;
      if (typeof l === "string") return fail(l);
      const card = await createTicket(b.ws.id, title.trim(), l?.id, to ? { laneId: to.id } : {});
      if (description) await updateTicket(card.threadId, { snippet: description });
      await note(b.user.id, card.threadId, "ticket created");
      return ok({ card: card.threadId, list: to ? listName(b.lanes, to) : "first list", label: l?.name });
    }),
  );

  server.registerTool(
    "link_cards",
    {
      title: "Link cards",
      description: "Put one card (or email) into another: its emails, tasks and notes join that card, which keeps its own list (or takes this one's if it had none).",
      inputSchema: { card_id: z.string().describe("the card that goes in"), into_card_id: z.string().describe("the card it joins") },
    },
    as(ctx, async ({ card_id, into_card_id }: { card_id: string; into_card_id: string }) => {
      const userId = (await requireUser()).id;
      const e = await cardFor(userId, card_id);
      if (typeof e === "string") return fail(e);
      const res = await linkCards(into_card_id, snapshot(e));
      if (res.error || !res.card) return fail(res.error ?? "Couldn't link them.");
      await note(userId, into_card_id, `linked in: ${e.title}`);
      return ok({ linked: card_id, into: into_card_id });
    }),
  );

  return server;
}

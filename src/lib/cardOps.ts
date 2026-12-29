import "server-only";
import {
  addTask,
  archiveDoneCards,
  archiveThreads,
  arrangeEmails,
  linkCards,
  setEmailLabels,
  updateTask,
} from "@/app/actions";
import { boardEmailsFor, ensureMainWorkflow, loadWorkspace } from "./board";
import { saveBrief, type BriefPatch } from "./brief";
import { belongsInMargo } from "./margo";
import { checkBrief, type BriefFile, type ListChange } from "./briefOps";
import { db } from "./db";
import { listLabels, type MailLabel } from "./mail";
import { groupCards } from "./groupCards";
import { cleanLabelName } from "./format";
import { splitCard, splitWords, type SplitPick } from "./splitCard";
import { requireUser } from "./session";
import type { BoardEmail, LaneDTO, ThreadSnapshot } from "./types";
import type { ChangeAction } from "./agentRules";

// Changes to cards as agents make them: shared by the MCP tools (acting
// straight away) and by approving a change an agent proposed, so an approved
// change is made exactly as the agent would have made it. All run as the user
// (inside runAs, or the user's own request).

export const snapshot = (e: BoardEmail): ThreadSnapshot => ({ threadId: e.threadId, subject: e.subject, from: e.from, snippet: e.snippet, date: e.date, labelIds: e.labelIds });
export const cardLabelIds = (e: BoardEmail) => [...new Set([e.labelIds, ...e.threads.map((t) => t.labelIds)].flat())];

export async function board() {
  const user = await requireUser();
  const ws = await ensureMainWorkflow(user);
  const { workspace, emails } = await loadWorkspace(user.id, ws.id);
  const labels = await listLabels(user).catch(() => [] as MailLabel[]);
  return { user, ws, lanes: workspace.lanes, emails, ticketIds: workspace.ticketIds, labels };
}
export type Board = Awaited<ReturnType<typeof board>>;

export const labelNames = (b: Pick<Board, "labels">, ids: string[]) =>
  ids.flatMap((id) => {
    const l = b.labels.find((x) => x.id === id);
    return l ? [l.name] : id === "INBOX" ? ["Inbox"] : id === "STARRED" ? ["Starred"] : [];
  });

// A list's name as shown: a section is "Waiting › Needs assessment".
export const listName = (lanes: LaneDTO[], l: LaneDTO) => {
  const parent = l.parentId ? lanes.find((x) => x.id === l.parentId) : null;
  return parent ? `${parent.name} › ${l.name}` : l.name;
};
export const listOf = (b: Pick<Board, "lanes">, cardId: string) => b.lanes.find((l) => l.threadIds.includes(cardId));

// A list by id, its name, or "List › Section".
export function findList(b: Board, name: string): LaneDTO | string {
  const want = name.trim().toLowerCase().replace(/\s*(›|>|\/)\s*/g, " › ");
  const hit = b.lanes.find((l) => l.id === name) ?? b.lanes.find((l) => listName(b.lanes, l).toLowerCase() === want);
  if (hit) return hit;
  const byOwn = b.lanes.filter((l) => l.name.toLowerCase() === want);
  if (byOwn.length === 1) return byOwn[0];
  return `No list called "${name}". Lists: ${b.lanes.map((l) => listName(b.lanes, l)).join(", ")}.`;
}

// A label by id or its name ("pal/client/JR", "pal › client › JR").
export function findLabel(b: Pick<Board, "labels">, name: string): MailLabel | string {
  const want = name.trim().replace(/\s*(›|>)\s*/g, "/").toLowerCase();
  const hit = b.labels.find((l) => l.id === name || l.name.toLowerCase() === want);
  return hit ?? `No label called "${name}". Use list_labels to see them.`;
}

export async function cardFor(userId: string, cardId: string): Promise<BoardEmail | string> {
  const [e] = await boardEmailsFor(userId, [], [cardId]);
  if (!e) return `No card ${cardId}.`;
  if (e.partOf) return `${cardId} is an email on card ${e.partOf}: use that card.`;
  return e;
}

// A change noted on the card: by an agent ("Claude: moved to Waiting"), or the
// user's decision on an agent's proposal.
export async function note(userId: string, cardId: string, detail: string, kind = "mcp", actor = "") {
  const row = await db.email.findUnique({ where: { userId_threadId: { userId, threadId: cardId } }, select: { id: true } });
  if (row) await db.activity.create({ data: { userId, emailId: row.id, kind, detail: detail.slice(0, 120), actor: actor.slice(0, 60) } });
}

// What agents have done on a card (and the user's decisions on their
// proposals), newest first: apart from notes and the rest of its history.
// A card's history: what was done to it and by whom, newest first. You (in
// the app, or approving an agent's proposal) or an agent (through MCP).
export async function cardHistory(userId: string, cardId: string, take = 60) {
  const rows = await db.activity.findMany({
    where: { userId, email: { threadId: cardId } },
    orderBy: { createdAt: "desc" },
    take,
    select: { kind: true, detail: true, actor: true, createdAt: true },
  });
  return rows.map((r) => ({ by: r.actor || (r.kind === "mcp" ? "Agent" : "you"), did: describeActivity(r.kind, r.detail), at: r.createdAt.toISOString() }));
}

export function describeActivity(kind: string, detail: string): string {
  switch (kind) {
    case "ticket":
      return detail ? `Made the card: ${detail}` : "Made the card";
    case "thread":
      return detail ? `Added the email “${detail}”` : "Added an email";
    case "moved":
      return detail ? `Moved to ${detail}` : "Taken out of its list";
    case "note":
      return detail ? `Added a note: ${detail}` : "Added a note";
    case "task":
      return detail ? `Added the task “${detail}”` : "Added a task";
    case "taskDone":
      return detail ? `Ticked off “${detail}”` : "Ticked off a task";
    case "chased":
      return `Chased ${detail}`;
    case "later":
      return `Put off chasing: ${detail}`;
    case "replied":
      return detail ? `Heard back from ${detail}` : "Heard back";
    default:
      return detail || kind;
  }
}

export async function agentActivity(userId: string, cardId: string, take = 10) {
  const rows = await db.activity.findMany({
    where: { userId, kind: { in: ["mcp", "proposal"] }, email: { threadId: cardId } },
    orderBy: { createdAt: "desc" },
    take,
    select: { kind: true, detail: true, actor: true, createdAt: true },
  });
  return rows.map((r) => ({ by: r.kind === "proposal" ? "you" : r.actor || "Agent", did: r.detail, at: r.createdAt.toISOString() }));
}

// What an operation did, or why it couldn't.
export type Done = { ok: Record<string, unknown>; did: string } | { error: string };

const TRIAGE = /^(inbox|triage|unsorted|off board|none)$/i;

// Into a list (at the end), or "inbox" to take it off the board.
export async function moveCard(b: Board, e: BoardEmail, list: string): Promise<Done> {
  const from = listOf(b, e.threadId);
  const toTriage = TRIAGE.test(list.trim());
  const to = toTriage ? null : findList(b, list);
  if (typeof to === "string") return { error: to };
  if (to && from?.id === to.id) return { ok: { unchanged: true, list: listName(b.lanes, to) }, did: "" };
  const lanes = [
    ...(from ? [{ laneId: from.id, threadIds: from.threadIds.filter((t) => t !== e.threadId) }] : []),
    ...(to ? [{ laneId: to.id, threadIds: [...to.threadIds.filter((t) => t !== e.threadId), e.threadId] }] : []),
  ];
  await arrangeEmails(b.ws.id, { lanes, unsorted: to ? [] : [e.threadId], snapshots: to ? [snapshot(e)] : [] });
  // Back to sort: back in Gmail's Inbox, as the board does it.
  if (!to && !e.local && !e.labelIds.includes("INBOX")) await setEmailLabels(e.threadId, ["INBOX"], []);
  const where = to ? listName(b.lanes, to) : "the Inbox";
  return { ok: { moved: e.threadId, list: where }, did: `moved to ${where}` };
}

export async function archiveCard(b: Board, e: BoardEmail): Promise<Done> {
  const lane = listOf(b, e.threadId);
  if (lane) await archiveDoneCards(lane.id, [e.threadId]);
  else if (e.local) return { error: "A ticket not in a list can't be archived: move it to a list first." };
  else {
    const res = await archiveThreads([e.threadId]);
    if (res.error) return { error: res.error };
  }
  return { ok: { archived: e.threadId }, did: lane ? `archived from ${listName(b.lanes, lane)}` : "archived in Gmail" };
}

export async function relabelCard(b: Board, e: BoardEmail, label: string, add: boolean): Promise<Done> {
  const l = findLabel(b, label);
  if (typeof l === "string") return { error: l };
  if (add) {
    const res = await setEmailLabels(e.threadId, [l.id], []);
    if (res.error) return { error: res.error };
  } else {
    // Off every email on the card that has it, or the card would still carry it.
    const carrying = [e.threadId, ...e.threads.map((t) => t.threadId)].filter(
      (t, i, all) => all.indexOf(t) === i && (t === e.threadId ? e.labelIds : (e.threads.find((x) => x.threadId === t)?.labelIds ?? [])).includes(l.id),
    );
    if (!carrying.length) return { ok: { unchanged: true }, did: "" };
    for (const t of carrying) {
      const res = await setEmailLabels(t, [], [l.id]);
      if (res.error) return { error: res.error };
    }
  }
  return { ok: { card: e.threadId, [add ? "added" : "removed"]: l.name }, did: `${add ? "label added" : "label removed"}: ${l.name}` };
}

export async function linkInto(userId: string, e: BoardEmail, intoCardId: string): Promise<Done> {
  const into = await cardFor(userId, intoCardId);
  if (typeof into === "string") return { error: into };
  const res = await linkCards(into.threadId, snapshot(e));
  if (res.error || !res.card) return { error: res.error ?? "Couldn't link them." };
  return { ok: { linked: e.threadId, into: into.threadId }, did: `linked into: ${into.title}` };
}

// It notes itself on both cards, so there's nothing more to say in `did`.
export async function splitOff(b: Board, e: BoardEmail, c: Extract<Change, { action: "split" }>, by: string): Promise<Done> {
  const res = await splitCard(b.user.id, b.ws.id, e.threadId, c, c.into_card_id ? { cardId: c.into_card_id } : { title: c.title ?? "" }, by);
  if ("error" in res) return { error: res.error };
  return { ok: { card: e.threadId, moved: splitWords(c), to: { id: res.to.threadId, number: res.to.number !== null ? `#${res.to.number}` : undefined, title: res.to.title, ...(res.made ? { new: true } : {}) } }, did: "" };
}

// Label names as agents write them: "pal › client › JR" too.
const labelPath = (name: string) => cleanLabelName(name.replace(/[›>]/g, "/"));

// Several cards under one label, made if it isn't there. It notes itself on each card.
export async function groupUnder(b: Board, cardIds: string[], label: string, by: string): Promise<Done> {
  const res = await groupCards(b.user, cardIds, labelPath(label), by);
  if ("error" in res) return { error: res.error };
  return { ok: { label: res.label.name, ...(res.made ? { new_label: true } : {}), cards: res.cards.map((c) => ({ id: c.threadId, number: c.number !== null ? `#${c.number}` : undefined, title: c.title })), changed: res.changed }, did: "" };
}

// A change an agent can propose (and approving it makes it).
export type Change =
  | { action: "move"; list: string }
  | { action: "archive" }
  | { action: "link"; into_card_id: string }
  | ({ action: "split"; into_card_id?: string; title?: string } & SplitPick)
  | { action: "add_label"; label: string }
  | { action: "remove_label"; label: string }
  | { action: "group"; label: string; card_ids: string[] } // the card it's on, and these
  | { action: "add_task"; title: string; due_date?: string; owner?: string }
  | { action: "update_task"; task_id: string; done?: boolean; title?: string; due_date?: string | null; owner?: string }
  | {
      action: "update_brief";
      where_its_at?: string;
      waiting_on?: string;
      waiting_since?: string;
      waiting_until?: string;
      decisions?: ListChange<string>;
      watch?: ListChange<string>;
      files?: ListChange<BriefFile>;
    };

export const briefPatchOf = (c: Extract<Change, { action: "update_brief" }>): BriefPatch => ({
  whereItsAt: c.where_its_at,
  waitingOn: c.waiting_on,
  waitingSince: c.waiting_since === undefined ? undefined : c.waiting_since || null,
  waitingUntil: c.waiting_until === undefined ? undefined : c.waiting_until || null,
  decisions: c.decisions,
  watch: c.watch,
  files: c.files,
});

// The change in a few words, as the user sees it to approve.
export function describeChange(b: Board, c: Change, taskTitle?: string): string {
  const list = (name: string) => {
    const l = TRIAGE.test(name.trim()) ? null : findList(b, name);
    return l === null ? "the Inbox (off the board)" : typeof l === "string" ? name : listName(b.lanes, l);
  };
  switch (c.action) {
    case "move":
      return `Move to ${list(c.list)}`;
    case "archive":
      return "Archive it";
    case "link":
      return `Link it into ${b.emails[c.into_card_id]?.title ?? "another card"}`;
    case "split":
      return `Split off ${splitWords(c)} to ${c.into_card_id ? (b.emails[c.into_card_id]?.title ?? "another card") : `a new card, “${c.title}”`}`;
    case "add_label":
      return `Add the label ${c.label}`;
    case "remove_label":
      return `Remove the label ${c.label}`;
    case "group": {
      const path = labelPath(c.label);
      const isNew = !b.labels.some((l) => l.name.toLowerCase() === path.toLowerCase());
      const others = [...new Set(c.card_ids)].map((id) => b.emails[id]).map((e) => (e ? `${e.number !== null ? `#${e.number} ` : ""}${e.title}` : "another card"));
      return `Group ${others.length ? `with ${others.join("; ")} ` : ""}under the ${isNew ? "new " : ""}label ${path}, in place of the labels above it`;
    }
    case "add_task":
      return `Add a task: ${c.title}${c.owner ? ` (${c.owner})` : ""}${c.due_date ? `, due ${c.due_date}` : ""}`;
    case "update_task": {
      const parts = [
        c.done !== undefined ? (c.done ? "tick it done" : "untick it") : "",
        c.title ? `rename it "${c.title}"` : "",
        c.due_date !== undefined ? (c.due_date ? `due ${c.due_date}` : "no due date") : "",
        c.owner !== undefined ? (c.owner ? `owner ${c.owner}` : "no owner") : "",
      ].filter(Boolean);
      return `Task "${taskTitle ?? "?"}": ${parts.join(", ") || "no change"}`;
    }
    case "update_brief": {
      const parts = [
        c.where_its_at !== undefined ? `where it's at: "${c.where_its_at}"` : "",
        c.waiting_on !== undefined ? (c.waiting_on ? `waiting on ${c.waiting_on}` : "not waiting on anyone") : "",
        c.waiting_until !== undefined ? (c.waiting_until ? `waiting until ${c.waiting_until}` : "no wait date") : "",
        c.decisions ? "decisions" : "",
        c.watch ? "things to watch" : "",
        c.files ? "files" : "",
      ].filter(Boolean);
      return `Brief: ${parts.join("; ") || "no change"}`;
    }
  }
}

// Whether a proposed change can be made, before it's queued: the list, label,
// task or card it names exists. An error message, or null.
export async function checkChange(b: Board, e: BoardEmail, c: Change): Promise<string | null> {
  switch (c.action) {
    case "move": {
      if (TRIAGE.test(c.list.trim())) return null;
      const l = findList(b, c.list);
      return typeof l === "string" ? l : null;
    }
    case "add_label":
    case "remove_label": {
      const l = findLabel(b, c.label);
      return typeof l === "string" ? l : null;
    }
    case "group": {
      if (!labelPath(c.label)) return "Give the label a name.";
      for (const id of c.card_ids) {
        const other = await cardFor(b.user.id, id);
        if (typeof other === "string") return other;
      }
      return null;
    }
    case "link": {
      const into = await cardFor(b.user.id, c.into_card_id);
      if (typeof into === "string") return into;
      return into.threadId === e.threadId ? "A card can't be linked into itself." : null;
    }
    case "split": {
      if (!splitWords(c)) return "Say what to split off: tasks, notes, emails, chat, decisions, watch or files.";
      if (!c.into_card_id) return c.title?.trim() ? null : "Give into_card_id, or a title for the new card.";
      const into = await cardFor(b.user.id, c.into_card_id);
      if (typeof into === "string") return into;
      return into.threadId === e.threadId ? "Split into a different card." : null;
    }
    case "update_task": {
      const t = await db.task.findFirst({ where: { id: c.task_id, userId: b.user.id, email: { threadId: e.threadId } }, select: { id: true } });
      return t ? null : `No task ${c.task_id} on this card.`;
    }
    case "add_task":
      return c.title?.trim() ? null : "A task needs a title.";
    case "archive":
      return null;
    case "update_brief":
      return checkBrief(c) ?? belongsInMargo(e, c);
  }
}

// Makes a change (an approved proposal), as the agent's own tool would have.
export async function applyChange(b: Board, e: BoardEmail, c: Change, by: string): Promise<Done> {
  switch (c.action) {
    case "move":
      return moveCard(b, e, c.list);
    case "archive":
      return archiveCard(b, e);
    case "link":
      return linkInto(b.user.id, e, c.into_card_id);
    case "split":
      return splitOff(b, e, c, by);
    case "add_label":
      return relabelCard(b, e, c.label, true);
    case "remove_label":
      return relabelCard(b, e, c.label, false);
    case "group":
      return groupUnder(b, [e.threadId, ...c.card_ids], c.label, by);
    case "add_task": {
      const task = await addTask(snapshot(e), c.title.trim(), c.due_date ?? null, false, false, c.owner ?? "");
      return { ok: { task }, did: `task added: ${task.title}` };
    }
    case "update_task": {
      await updateTask(c.task_id, {
        ...(c.done !== undefined ? { done: c.done } : {}),
        ...(c.title ? { title: c.title } : {}),
        ...(c.due_date !== undefined ? { dueDate: c.due_date } : {}),
        ...(c.owner !== undefined ? { owner: c.owner } : {}),
      });
      return { ok: { task: c.task_id, updated: true }, did: "task changed" };
    }
    case "update_brief": {
      const refused = belongsInMargo(e, c); // a case may have been linked since it was proposed
      if (refused) return { error: refused };
      const brief = await saveBrief(b.user.id, e.threadId, briefPatchOf(c), by);
      return { ok: { brief }, did: "brief updated" };
    }
  }
}

export const changeAction = (c: Change): ChangeAction => c.action;

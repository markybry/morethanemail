import "server-only";
import { deleteLabel } from "@/app/actions";
import { boardEmailsFor } from "./board";
import { db } from "./db";
import { cleanLabelName, isLocalThread } from "./format";
import { createLabel, isAssignableLabel, listLabels, mailErrorMessage, modifyThreadLabels, type MailLabel } from "./mail";
import { relatedTo } from "./relations";
import type { BoardEmail } from "./types";

// Grouping cards under a label: when one card has grown into several pieces of
// work, a label (new, or one there already) holds the pieces together, so no one
// card has to be the head. It takes the place of the labels above it: a card
// under Clients/JR/Move no longer carries Clients/JR as well (JR's board shows
// its sub-labels' cards anyway). A card's other labels stay.

type Was = { threadId: string; added: string[]; removed: string[] };
export type GroupUndo = { labelId: string; made: boolean; threads: Was[]; cards: string[] };
export type GroupResult = { label: MailLabel; made: boolean; changed: number; cards: BoardEmail[]; undo: GroupUndo } | { error: string };
type User = Parameters<typeof createLabel>[0];

const MAX = 50;

// One thread's labels, in Gmail (or here only, for a ticket with no email). It
// stays in or out of the Inbox as it was: a waiting reply mustn't slip away.
async function relabel(user: User, threadId: string, add: string[], remove: string[]) {
  const row = await db.email.findUnique({ where: { userId_threadId: { userId: user.id, threadId } }, select: { id: true, labelIds: true } });
  if (!row) return;
  const labelIds = isLocalThread(threadId) ? [...new Set([...row.labelIds.filter((l) => !remove.includes(l)), ...add])] : await modifyThreadLabels(user, threadId, add, remove);
  await db.email.update({ where: { id: row.id }, data: { labelIds } });
}

export async function groupCards(user: User, cardIds: string[], name: string, actor = ""): Promise<GroupResult> {
  const path = cleanLabelName(name);
  if (!path) return { error: "Give the label a name." };
  const ids = [...new Set(cardIds)];
  if (!ids.length) return { error: "Pick the cards to group." };
  if (ids.length > MAX) return { error: `That's more than ${MAX} cards: group fewer at a time.` };
  const rows = await db.email.findMany({
    where: { userId: user.id, threadId: { in: ids } },
    select: { id: true, threadId: true, parentId: true, labelIds: true, threads: { select: { threadId: true, labelIds: true } } },
  });
  if (rows.length !== ids.length || rows.some((r) => r.parentId)) return { error: "One of those cards no longer exists, or is part of another card now. Nothing was changed." };

  const done: Was[] = [];
  let label: MailLabel | undefined;
  let made = false;
  const undo = (): GroupUndo => ({ labelId: label!.id, made, threads: done, cards: ids });
  try {
    // Asked afresh, so a label made in Gmail lately isn't taken for a new one.
    const before = await listLabels(user, [], true);
    made = !before.some((l) => l.name.toLowerCase() === path.toLowerCase());
    label = await createLabel(user, path);
    const id = label.id;
    const above = before.filter((l) => label!.name.startsWith(`${l.name}/`)).map((l) => l.id);
    const below = new Set(before.filter((l) => l.name.startsWith(`${label!.name}/`)).map((l) => l.id));
    const changed: typeof rows = [];
    for (const card of rows) {
      let any = false;
      for (const t of [card, ...card.threads]) {
        const was: Was = {
          threadId: t.threadId,
          added: t.labelIds.some((l) => l === id || below.has(l)) ? [] : [id],
          removed: t.labelIds.filter((l) => above.includes(l)),
        };
        if (!was.added.length && !was.removed.length) continue;
        done.push(was); // before it's made: a failure half way is put back too
        await relabel(user, was.threadId, was.added, was.removed);
        any = true;
      }
      if (any) changed.push(card);
    }
    if (actor && changed.length) await db.activity.createMany({ data: changed.map((c) => ({ userId: user.id, emailId: c.id, kind: "mcp", actor, detail: `label added: ${label!.name}`.slice(0, 200) })) });
    return { label, made, changed: changed.length, cards: await boardEmailsFor(user.id, [], ids), undo: undo() };
  } catch (e) {
    console.error("groupCards failed", e);
    const back = label ? await ungroupCards(user, undo()) : {};
    return { error: `${mailErrorMessage(e)} ${back.error ? "Some cards may have kept the new label." : "Nothing was changed."}` };
  }
}

// Puts a grouping back: each email's labels as they were, and a label made for
// it goes, unless something else has come to use it.
export async function ungroupCards(user: User, u: GroupUndo): Promise<{ cards?: BoardEmail[]; deleted?: string[]; error?: string }> {
  if (![u.labelId, ...u.threads.flatMap((t) => [...t.added, ...t.removed])].every(isAssignableLabel)) return { error: "Those labels can't be changed here." };
  let failed = "";
  for (const t of u.threads) {
    try {
      await relabel(user, t.threadId, t.removed, t.added);
    } catch (e) {
      failed = mailErrorMessage(e);
    }
  }
  let deleted: string[] | undefined;
  if (u.made && !failed) {
    const all = await listLabels(user, [], true).catch(() => []);
    const me = all.find((l) => l.id === u.labelId);
    const used = !me || all.some((l) => l.name.startsWith(`${me.name}/`)) || (await db.email.count({ where: { userId: user.id, labelIds: { has: u.labelId } } })) > 0;
    if (!used) deleted = (await deleteLabel(u.labelId)).deleted;
  }
  return { cards: await boardEmailsFor(user.id, [], u.cards), deleted, ...(failed ? { error: failed } : {}) };
}

// The cards related to one that could join its group, with their labels.
export type GroupChoice = { id: string; title: string; number: number | null; labelIds: string[]; open: boolean };
export async function relatedChoices(userId: string, cardId: string): Promise<GroupChoice[]> {
  const related = await relatedTo(userId, cardId);
  const cards = await boardEmailsFor(userId, [], related.map((r) => r.id));
  return related.flatMap((r) => {
    const c = cards.find((x) => x.threadId === r.id);
    // One since linked into another card is that card's now.
    if (!c || c.partOf || c.threadId === cardId) return [];
    return [{ id: r.id, title: r.title, number: r.number, labelIds: [...new Set([c.labelIds, ...c.threads.map((t) => t.labelIds)].flat())], open: r.state === "on the board" }];
  });
}

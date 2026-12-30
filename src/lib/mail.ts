import "server-only";
import type { User } from "@prisma/client";
import type { gmail_v1 } from "googleapis";
import { gmailFor } from "./google";
import { db } from "./db";
import { DRAFT_ONLY } from "./format";
import { parseMessageParts, type Attachment } from "./mime";
import { demoCreateLabel, demoDeleteLabel, demoLabels, demoModifyLabels, demoRenameLabel, demoThreadDetail, demoThreads } from "./demo-mail";

export type ThreadSummary = {
  threadId: string;
  subject: string;
  from: string;
  snippet: string;
  date: string; // ISO, of the latest message
  unread: boolean;
  messageCount: number;
  labelIds: string[];
  historyId?: string; // Gmail's version of the thread when fetched
  sent?: boolean; // the latest message is the user's own, from any of their addresses
};

// Gmail limits quota units per user per minute (a thread lookup costs 10), and
// enforces it over short windows, so firing dozens of lookups at once trips it.
// Lookups run a few at a time, and a rate-limited one waits and tries again.
const GMAIL_PARALLEL = 8;

export function isRateLimited(e: unknown): boolean {
  const err = e as { code?: unknown; status?: number; message?: string };
  const status = err.status ?? err.code;
  if (status === 429) return true;
  return status === 403 && /rate ?limit|quota exceeded|too many concurrent/i.test(err.message ?? "");
}

// Gmail also caps each user's rate per second (about 25 thread lookups), so
// lookups that do reach Gmail are spaced out per user: a big first load (a
// label with many sub-labels) takes a little longer instead of being refused.
const GMAIL_GAP_MS = 55;
const nextSlot = new Map<string, number>();
async function paced(userId: string): Promise<void> {
  const now = Date.now();
  const at = Math.max(now, nextSlot.get(userId) ?? 0);
  nextSlot.set(userId, at + GMAIL_GAP_MS);
  if (nextSlot.size > 500) nextSlot.clear();
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

// Refused for going too fast: wait and try again, for up to half a minute.
async function withBackoff<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= 5 || !isRateLimited(e)) throw e;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt + Math.random() * 500));
    }
  }
}

// Like Promise.all over items, with at most `limit` running at once.
async function mapLimited<T, R>(items: T[], fn: (item: T) => Promise<R>, limit = GMAIL_PARALLEL): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// Gmail nests labels by name: "Clients/Acme" sits under "Clients".
export type MailLabel = { id: string; name: string; unread: number; color?: string };

export type MessageDetail = {
  id: string;
  from: string;
  to: string;
  date: string; // ISO
  subject: string;
  html: string | null;
  text: string | null;
  attachments: Attachment[];
  sent?: boolean; // the user sent it, from any of their addresses
};

export type ThreadDetail = { threadId: string; subject: string; messages: MessageDetail[]; drafts?: MessageDetail[]; unread?: boolean }; // drafts: not sent, so not among the messages; unread: a message is unread in Gmail

export const INBOX = "INBOX";

// The app's own mark, kept with a thread's labels: nothing in it has been sent
// or received yet, only a draft. (Gmail's DRAFT label is on any thread with a draft.)
export { DRAFT_ONLY } from "./format";

// A draft isn't a message until it's sent: it never counts as a thread's latest
// email, or a reply the user hasn't sent would clear "New reply".
const isDraft = (m: gmail_v1.Schema$Message) => !!m.labelIds?.includes("DRAFT");
function realMessages(all: gmail_v1.Schema$Message[]) {
  const sent = all.filter((m) => !isDraft(m));
  return sent.length ? { messages: sent, draftOnly: false } : { messages: all, draftOnly: all.length > 0 };
}
function threadLabelIds(all: gmail_v1.Schema$Message[]): string[] {
  const { messages, draftOnly } = realMessages(all);
  return [...new Set([...messages.flatMap((m) => m.labelIds ?? []), ...(draftOnly ? [DRAFT_ONLY] : [])])];
}

// Gmail's search name for a label: "Clients/JR Lease" is label:clients-jr-lease.
const searchName = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");

// ---------- labels, kept in server memory ----------
// Labels rarely change, and asking Gmail for them on every page and list was a
// big share of the calls that got the app throttled. The list of labels is kept
// for an hour, unread counts for a couple of minutes. Labels made through the
// app clear it straight away; one renamed or deleted in Gmail shows within the
// hour, and one made in Gmail as soon as it's opened. Each server has its own
// copy, so a label the browser knows but a copy lacks makes that copy refetch.
type GmailLabel = { id: string; name: string; type: string; color?: string };
const LABELS_TTL = 60 * 60_000;
const UNREAD_TTL = 2 * 60_000;
const labelCache = new Map<string, { labels: GmailLabel[]; at: number }>();
const unreadCache = new Map<string, { counts: Map<string, number>; at: number }>();

async function gmailLabels(user: User): Promise<GmailLabel[]> {
  const hit = labelCache.get(user.id);
  if (hit && Date.now() - hit.at < LABELS_TTL) return hit.labels;
  const res = await withBackoff(() => gmailFor(user).users.labels.list({ userId: "me" }));
  const labels = (res.data.labels ?? [])
    .filter((l) => l.id && l.name)
    .map((l) => ({ id: l.id!, name: l.name!, type: l.type ?? "user", color: l.color?.backgroundColor ?? undefined }));
  if (labelCache.size > 500) labelCache.clear();
  labelCache.set(user.id, { labels, at: Date.now() });
  return labels;
}

// The cached list, fetched again first if it's missing any of `ids`. The app
// runs on several servers, each with its own copy: a label made through one
// isn't in the others' copies until they ask Gmail again.
async function gmailLabelsWith(user: User, ids: string[]): Promise<GmailLabel[]> {
  const labels = await gmailLabels(user);
  const have = new Set(labels.map((l) => l.id));
  if (ids.every((id) => id === INBOX || have.has(id))) return labels;
  forgetLabels(user.id);
  return gmailLabels(user);
}

// After mail is marked read: the labels' unread counts are asked for again.
export function forgetUnread(userId: string) {
  unreadCache.delete(userId);
}

// After a label is made (or anything else that changes the list) in the app.
export function forgetLabels(userId: string) {
  labelCache.delete(userId);
  unreadCache.delete(userId);
}

// A label and every label under it ("Clients/JR" and "Clients/JR/Lease").
export async function labelWithSubLabels(user: User, labelId: string): Promise<{ id: string; name: string }[]> {
  if (labelId === INBOX) return [{ id: INBOX, name: "Inbox" }];
  const all = user.isDemo ? demoLabels() : await gmailLabelsWith(user, [labelId]);
  const self = all.find((l) => l.id === labelId);
  if (!self) return [{ id: labelId, name: "" }];
  return all.filter((l) => l.id === labelId || l.name.startsWith(`${self.name}/`)).map((l) => ({ id: l.id, name: l.name }));
}

// The user's labels grouped by top-level name ("PAL" and "PAL/Staff" together),
// for searching one top-level label at a time, as All's rows are.
export async function topLabelGroups(user: User): Promise<{ name: string }[][]> {
  const own = user.isDemo ? demoLabels() : (await gmailLabels(user)).filter((l) => l.type === "user");
  const groups = new Map<string, { name: string }[]>();
  for (const l of own) {
    const top = l.name.split("/")[0];
    groups.set(top, [...(groups.get(top) ?? []), { name: l.name }]);
  }
  return [...groups.values()];
}

// One page of threads, newest first: in any of `labels` (a label and its
// sub-labels), or in all mail with none. For the inbox, primaryOnly matches
// Gmail's Primary tab. A query narrows the list. Gmail leaves out spam and trash.
export async function listThreads(
  user: User,
  opts: {
    labels?: { id: string; name: string }[];
    inboxOrLabelled?: boolean;
    after?: Date; // only threads with a message after this
    primaryOnly?: boolean;
    query?: string;
    pageToken?: string;
    excludeFrom?: string[]; // senders to leave out
  },
): Promise<{ threads: ThreadSummary[]; nextPageToken?: string }> {
  const query = opts.query?.trim();
  const labels = opts.labels ?? [];
  const primaryOnly = labels.length === 1 && labels[0].id === INBOX && !!opts.primaryOnly;
  if (user.isDemo) {
    const ids = labels.map((l) => l.id);
    const all = demoThreads(undefined, false, query).filter((t) => !opts.after || new Date(t.date) > opts.after);
    const threads = ids.length
      ? all.filter((t) => t.labelIds.some((l) => ids.includes(l)))
      : opts.inboxOrLabelled
        ? all.filter((t) => t.labelIds.some((l) => l.startsWith("Label_")))
        : all;
    const muted = new Set(opts.excludeFrom ?? []);
    const keep = (t: ThreadSummary) => !muted.has((t.from.match(/<([^>]+)>/)?.[1] ?? t.from).trim().toLowerCase());
    return { threads: (primaryOnly ? demoThreads(INBOX, true, query) : threads).filter(keep) };
  }

  // One label filters by id; several (with sub-labels) become an OR search.
  const anyOf = labels.length > 1 ? `{${labels.map((l) => `label:${searchName(l.name)}`).join(" ")}}` : "";
  // "Recent": what has been triaged, i.e. anything filed under one of the
  // user's labels (cards in a status are added by the board).
  const scope = opts.inboxOrLabelled ? "has:userlabels" : "";
  const after = opts.after ? `after:${Math.floor(opts.after.getTime() / 1000)}` : "";
  const exclude = (opts.excludeFrom ?? []).map((a) => `-from:${a.replace(/[^\w.@+-]/g, "")}`).join(" ");
  const q = [primaryOnly ? "category:primary" : "", anyOf, scope, after, exclude, query ?? ""].filter(Boolean).join(" ");
  const gmail = gmailFor(user);
  const res = await gmail.users.threads.list({
    userId: "me",
    labelIds: labels.length === 1 ? [labels[0].id] : undefined,
    q: q || undefined,
    maxResults: 30,
    pageToken: opts.pageToken,
  });
  const listed = res.data.threads ?? [];
  return { threads: await summarizeThreads(user, listed), nextPageToken: res.data.nextPageToken ?? undefined };
}

// Several Gmail searches, each its own newest page, merged newest first. Used to
// ask for exactly the mail a list needs (Primary, or from these senders) rather
// than the newest page of the whole Inbox, which thousands of notifications in
// Gmail's Updates tab fill within a day or two, pushing real mail out of sight.
// A search with labelIds only looks in mail carrying all of them.
// With pageToken, a search carries on from where it stopped. `more` lists the
// searches Gmail has further results for, ready to ask for the next page.
export type MailSearch = { q: string; max: number; labelIds?: string[]; pageToken?: string };
export async function listSearches(user: User, searches: MailSearch[]): Promise<{ threads: ThreadSummary[]; more: MailSearch[] }> {
  if (!searches.length) return { threads: [], more: [] };
  if (user.isDemo) return { threads: (await listThreads(user, { labels: [{ id: INBOX, name: "Inbox" }] })).threads, more: [] };
  const gmail = gmailFor(user);
  const pages = await mapLimited(
    searches,
    (s) =>
      withBackoff(async () => {
        await paced(user.id);
        return gmail.users.threads.list({
          userId: "me",
          labelIds: s.labelIds?.length ? s.labelIds : undefined,
          q: s.q,
          maxResults: s.max,
          pageToken: s.pageToken,
        });
      }).then((r) => ({ threads: r.data.threads ?? [], next: r.data.nextPageToken ?? undefined })),
    3,
  );
  const seen = new Set<string>();
  const refs = pages.flatMap((p) => p.threads).filter((t) => !!t.id && !seen.has(t.id) && !!seen.add(t.id));
  const threads = await summarizeThreads(user, refs, 4);
  const more = searches.flatMap((s, i) => (pages[i].next ? [{ ...s, pageToken: pages[i].next }] : []));
  return { threads: threads.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()), more };
}

// "In any of these labels", as a Gmail search term.
export function labelsSearch(labels: { name: string }[]): string {
  return `{${labels.map((l) => `label:${searchName(l.name)}`).join(" ")}}`;
}

// Senders as Gmail search terms, a few dozen to a search (each in braces is
// Gmail's "any of"), so no one search gets too long.
export function fromSearches(senders: string[], perSearch = 40): string[] {
  const terms = [...new Set(senders.map((s) => s.trim().toLowerCase().replace(/[^\w.@+-]/g, "")).filter((s) => s.includes(".")))].map((s) => `from:${s}`);
  const out: string[] = [];
  for (let i = 0; i < terms.length; i += perSearch) out.push(`{${terms.slice(i, i + perSearch).join(" ")}}`);
  return out;
}

// Thread metadata by thread, kept in server memory. Gmail's list calls give each
// thread's historyId (a version that changes with any new message or label), so
// a thread whose historyId hasn't moved is served from here instead of costing
// another 10-unit lookup. Survives between requests while the server instance lives.
const META_HEADERS = ["Subject", "From", "Date", "To", "Cc"];
const threadCache = new Map<string, gmail_v1.Schema$Thread>();
const CACHE_MAX = 5000;

type ThreadRef = string | { id?: string | null; historyId?: string | null };

function cacheThread(key: string, t: gmail_v1.Schema$Thread) {
  threadCache.delete(key);
  threadCache.set(key, t);
  if (threadCache.size > CACHE_MAX) threadCache.delete(threadCache.keys().next().value!);
}

// Just what the app reads of a thread's metadata, to keep in the database.
function slimThread(t: gmail_v1.Schema$Thread): gmail_v1.Schema$Thread {
  return {
    id: t.id,
    historyId: t.historyId,
    messages: (t.messages ?? []).map((m) => ({
      id: m.id,
      labelIds: m.labelIds,
      snippet: m.snippet,
      internalDate: m.internalDate,
      payload: { headers: m.payload?.headers?.map((h) => ({ name: h.name, value: h.value })) },
    })),
  };
}

// Threads kept in the database (see ThreadMeta) whose historyId is still the one
// Gmail's list gives go into server memory first, so they aren't looked up
// again. The database is only a shortcut: if it fails, Gmail is asked as before.
async function primeThreads(user: User, refs: ThreadRef[]) {
  const want = new Map<string, string>();
  for (const r of refs) {
    if (typeof r === "string" || !r.id || !r.historyId) continue;
    if (threadCache.get(`${user.id}:${r.id}`)?.historyId !== r.historyId) want.set(r.id, r.historyId);
  }
  if (!want.size) return;
  try {
    const rows = await db.threadMeta.findMany({ where: { userId: user.id, threadId: { in: [...want.keys()] } }, select: { threadId: true, historyId: true, data: true } });
    for (const row of rows) if (want.get(row.threadId) === row.historyId) cacheThread(`${user.id}:${row.threadId}`, row.data as gmail_v1.Schema$Thread);
  } catch (e) {
    console.warn("Reading kept threads failed", e);
  }
}

// Keep what Gmail just said about these threads, for next time.
async function keepThreads(user: User, threads: gmail_v1.Schema$Thread[]) {
  const fresh = threads.filter((t) => t.id && t.historyId);
  if (!fresh.length) return;
  const ids = fresh.map((t) => t.id!);
  try {
    await db.$transaction([
      db.threadMeta.deleteMany({ where: { userId: user.id, threadId: { in: ids } } }),
      db.threadMeta.createMany({
        data: fresh.map((t) => ({ userId: user.id, threadId: t.id!, historyId: t.historyId!, data: slimThread(t) as object })),
        skipDuplicates: true,
      }),
    ]);
  } catch (e) {
    console.warn("Keeping threads failed", e);
  }
}

// Look threads up (kept ones first), and keep the ones Gmail was asked about.
async function threadsMeta<T>(user: User, refs: ThreadRef[], fn: (t: gmail_v1.Schema$Thread | null, ref: ThreadRef) => T, parallel = GMAIL_PARALLEL): Promise<T[]> {
  await primeThreads(user, refs);
  const gmail = gmailFor(user);
  const fetched: gmail_v1.Schema$Thread[] = [];
  const out = await mapLimited(refs, async (ref) => fn(await getThreadMeta(user, gmail, ref, fetched), ref), parallel);
  await keepThreads(user, fetched);
  return out;
}

async function getThreadMeta(user: User, gmail: gmail_v1.Gmail, ref: ThreadRef, fetched?: gmail_v1.Schema$Thread[]): Promise<gmail_v1.Schema$Thread | null> {
  const id = typeof ref === "string" ? ref : ref.id;
  if (!id) return null;
  const known = typeof ref === "string" ? undefined : ref.historyId;
  const key = `${user.id}:${id}`;
  const cached = threadCache.get(key);
  if (known && cached?.historyId === known) return cached;
  try {
    const t = await withBackoff(async () => {
      await paced(user.id);
      return gmail.users.threads.get({ userId: "me", id, format: "metadata", metadataHeaders: META_HEADERS });
    });
    cacheThread(key, t.data);
    fetched?.push(t.data);
    return t.data;
  } catch (e) {
    if ((e as { code?: number }).code === 404) return null;
    throw e;
  }
}

// Current metadata for specific threads. Threads that no longer exist are left out.
// Pass list results (with historyId) rather than bare ids where possible, so unchanged threads come from memory.
export async function summarizeThreads(user: User, threads: ThreadRef[], parallel = GMAIL_PARALLEL): Promise<ThreadSummary[]> {
  if (user.isDemo) {
    const ids = threads.map((t) => (typeof t === "string" ? t : t.id));
    return demoThreads().filter((t) => ids.includes(t.threadId));
  }
  const results = await threadsMeta(user, threads, (t) => (t ? summarize(t) : null), parallel);
  return results.filter((t): t is ThreadSummary => t !== null);
}

// Which threads changed in Gmail since a historyId (one cheap call per 500
// changes), and Gmail's current historyId. Null when Gmail no longer has
// history that far back (about a week), and everything must be re-checked.
export async function changedThreadsSince(user: User, startHistoryId: string): Promise<{ changed: Set<string>; historyId: string } | null> {
  const gmail = gmailFor(user);
  const changed = new Set<string>();
  let pageToken: string | undefined;
  let historyId = startHistoryId;
  try {
    for (let page = 0; page < 20; page++) {
      const res = await withBackoff(() => gmail.users.history.list({ userId: "me", startHistoryId, pageToken, maxResults: 500 }));
      for (const h of res.data.history ?? []) for (const m of h.messages ?? []) if (m.threadId) changed.add(m.threadId);
      if (res.data.historyId) historyId = res.data.historyId;
      pageToken = res.data.nextPageToken ?? undefined;
      if (!pageToken) return { changed, historyId };
    }
    return null; // a huge amount changed: just re-check everything
  } catch (e) {
    if ((e as { code?: number }).code === 404) return null;
    throw e;
  }
}

// The label's display name, or null if the user has no such label.
// From the cached label list. A label it doesn't know may be one just made in
// Gmail, so the list is fetched again once before saying it doesn't exist.
export async function getLabelName(user: User, labelId: string): Promise<string | null> {
  if (labelId === INBOX) return "Inbox";
  if (user.isDemo) return demoLabels().find((l) => l.id === labelId)?.name ?? null;
  return (await gmailLabelsWith(user, [labelId])).find((l) => l.id === labelId)?.name ?? null;
}

// A label's parents from the top, then itself ("Clients", "Clients/Acme").
// Parents that aren't labels themselves are skipped.
export async function labelChain(user: User, labelId: string): Promise<{ labelId: string; name: string }[]> {
  if (labelId === INBOX) return [];
  const all = user.isDemo ? demoLabels() : await gmailLabelsWith(user, [labelId]);
  const self = all.find((l) => l.id === labelId);
  if (!self) return [];
  return all
    .filter((l) => l.id === labelId || self.name.startsWith(`${l.name}/`))
    .sort((a, b) => a.name.length - b.name.length)
    .map((l) => ({ labelId: l.id, name: l.name }));
}

// The user's own Gmail labels (not system ones like INBOX or CATEGORY_*),
// with unread thread counts. labels.list has no counts, so each label is
// fetched: that's one call per label, so the counts are kept for UNREAD_TTL.
// `known`: label ids the browser already has. If this server's copy lacks any
// (one made through another server), it asks Gmail again. `fresh`: ask Gmail
// anyway, after a label was deleted or moved (through this server or another).
export async function listLabels(user: User, known: string[] = [], fresh = false): Promise<MailLabel[]> {
  if (user.isDemo) return demoLabels();
  if (fresh) labelCache.delete(user.id);
  const own = (await gmailLabelsWith(user, known)).filter((l) => l.type === "user");
  const hit = unreadCache.get(user.id);
  let counts = hit && Date.now() - hit.at < UNREAD_TTL ? hit.counts : null;
  if (!counts || own.some((l) => !counts!.has(l.id))) {
    const gmail = gmailFor(user);
    const pairs = await mapLimited(own, async (l) => {
      const full = await withBackoff(() => gmail.users.labels.get({ userId: "me", id: l.id, fields: "threadsUnread" }));
      return [l.id, full.data.threadsUnread ?? 0] as const;
    });
    counts = new Map(pairs);
    if (unreadCache.size > 500) unreadCache.clear();
    unreadCache.set(user.id, { counts, at: Date.now() });
  }
  return own.map((l) => ({ id: l.id, name: l.name, unread: counts!.get(l.id) ?? 0, color: l.color })).sort((x, y) => x.name.localeCompare(y.name));
}

// Labels the app may add to or remove from a thread: the user's own labels, and
// INBOX (removing it archives). Other system labels (SPAM, TRASH, ...) are off limits.
export const isAssignableLabel = (id: string) => id === INBOX || id.startsWith("Label_");

// Move a whole thread to Gmail's Trash (recoverable there for 30 days), or back out.
export async function trashThread(user: User, threadId: string, trash: boolean): Promise<string[]> {
  if (user.isDemo) return trash ? demoModifyLabels(threadId, ["TRASH"], ["INBOX"]) : demoModifyLabels(threadId, ["INBOX"], ["TRASH"]);
  const gmail = gmailFor(user);
  const res = trash
    ? await gmail.users.threads.trash({ userId: "me", id: threadId })
    : await gmail.users.threads.untrash({ userId: "me", id: threadId });
  return threadLabelIds(res.data.messages ?? []);
}

// Apply and remove labels on a whole thread. Returns the thread's labels afterwards.
export async function modifyThreadLabels(user: User, threadId: string, add: string[], remove: string[]): Promise<string[]> {
  if (user.isDemo) return demoModifyLabels(threadId, add, remove);
  const res = await gmailFor(user).users.threads.modify({
    userId: "me",
    id: threadId,
    requestBody: { addLabelIds: add, removeLabelIds: remove },
  });
  return threadLabelIds(res.data.messages ?? []);
}

// A new Gmail label, which is also a new workspace. "Parent/Child" nests it.
// "Clients/JR" is a sub-label: each level is matched to an existing label
// whatever its case (so "clients/JR" lands under "Clients"), and any missing
// parent is created first so Gmail nests it. An existing label is reused.
export async function createLabel(user: User, name: string): Promise<MailLabel> {
  if (user.isDemo) return demoCreateLabel(name);
  const gmail = gmailFor(user);
  // A fresh list (not the cached one), so a label made in Gmail meanwhile is reused.
  forgetLabels(user.id);
  const existing = (await gmailLabels(user)).map((l) => ({ id: l.id, name: l.name }));
  const find = (path: string) => existing.find((l) => l.name.toLowerCase() === path.toLowerCase());
  let path = "";
  let label: { id: string; name: string } | undefined;
  for (const part of name.split("/")) {
    path = path ? `${path}/${part}` : part;
    label = find(path);
    if (!label) {
      const res = await gmail.users.labels.create({
        userId: "me",
        requestBody: { name: path, labelListVisibility: "labelShow", messageListVisibility: "show" },
      });
      label = { id: res.data.id!, name: res.data.name! };
      existing.push(label);
    }
    path = label.name; // keep the existing label's own casing for the next level
  }
  forgetLabels(user.id); // the new label shows everywhere straight away
  return { id: label!.id, name: label!.name, unread: 0 };
}

// Move a label (and everything under it) inside another, or to the top with "".
// Gmail nests by name, so it's a rename: "JR" into "Clients" becomes "Clients/JR"
// and "JR/Lease" becomes "Clients/JR/Lease". Ids stay, so nothing in the app that
// refers to the label changes. Returns what's wrong, if it can't be done.
export async function moveLabelTo(user: User, labelId: string, parentPath: string): Promise<string | null> {
  forgetLabels(user.id);
  const all = user.isDemo ? demoLabels() : (await gmailLabels(user)).filter((l) => l.type === "user");
  const me = all.find((l) => l.id === labelId);
  if (!me) return "That label no longer exists.";
  const inside = (name: string, path: string) => name === path || name.startsWith(`${path}/`);
  if (parentPath && !all.some((l) => inside(l.name, parentPath))) return "That label no longer exists.";
  if (parentPath && inside(parentPath, me.name)) return "A label can't go inside itself.";
  const to = parentPath ? `${parentPath}/${me.name.split("/").pop()}` : me.name.split("/").pop()!;
  if (to === me.name) return null;
  if (all.some((l) => l.name.toLowerCase() === to.toLowerCase())) return `There's already a label called ${to.split("/").join(" › ")}.`;
  // The label first, then the ones under it, so each lands under its new parent.
  const moving = all.filter((l) => inside(l.name, me.name)).sort((a, b) => a.name.length - b.name.length);
  for (const l of moving) {
    const name = to + l.name.slice(me.name.length);
    if (user.isDemo) demoRenameLabel(l.id, name);
    else await withBackoff(() => gmailFor(user).users.labels.patch({ userId: "me", id: l.id, requestBody: { name } }));
  }
  forgetLabels(user.id);
  return null;
}

// Delete a label in Gmail, with the labels under it. The mail itself stays
// (Gmail only takes the label off it). Returns the ids deleted.
export async function deleteLabelTree(user: User, labelId: string): Promise<{ ids?: string[]; error?: string }> {
  forgetLabels(user.id);
  const all = user.isDemo ? demoLabels() : (await gmailLabels(user)).filter((l) => l.type === "user");
  const me = all.find((l) => l.id === labelId);
  if (!me) return { error: "That label no longer exists." };
  // The deepest first, so a parent never goes while a label under it is left.
  const going = all.filter((l) => l.name === me.name || l.name.startsWith(`${me.name}/`)).sort((a, b) => b.name.length - a.name.length);
  const ids: string[] = [];
  for (const l of going) {
    if (user.isDemo) demoDeleteLabel(l.id);
    else await withBackoff(() => gmailFor(user).users.labels.delete({ userId: "me", id: l.id }));
    ids.push(l.id);
  }
  forgetLabels(user.id);
  return { ids };
}

// The files attached to a thread's messages: names, types and sizes only.
// Gmail is asked for just those fields, so a long thread stays cheap.
export async function threadAttachments(user: User, threadId: string): Promise<{ name: string; type: string; size: number }[]> {
  if (user.isDemo) return [];
  const part = "filename,mimeType,body/size,body/attachmentId";
  const res = await gmailFor(user).users.threads.get({
    userId: "me",
    id: threadId,
    format: "full",
    fields: `messages(labelIds,payload(${part},parts(${part},parts(${part},parts(${part},parts(${part}))))))`,
  });
  type Part = { filename?: string | null; mimeType?: string | null; body?: { size?: number | null; attachmentId?: string | null } | null; parts?: Part[] | null };
  const out: { name: string; type: string; size: number }[] = [];
  const walk = (p: Part | null | undefined) => {
    if (!p) return;
    if (p.filename && p.body?.attachmentId) out.push({ name: p.filename, type: p.mimeType ?? "", size: p.body.size ?? 0 });
    p.parts?.forEach(walk);
  };
  for (const m of res.data.messages ?? []) if (!isDraft(m)) walk(m.payload as Part);
  return out;
}

// An attachment's bytes, from Gmail.
export async function getAttachmentBytes(user: User, messageId: string, attachmentId: string): Promise<Buffer> {
  if (user.isDemo) throw new Error("No attachments in demo mode.");
  const res = await gmailFor(user).users.messages.attachments.get({ userId: "me", messageId, id: attachmentId });
  return Buffer.from(res.data.data ?? "", "base64url");
}

export async function getThread(user: User, threadId: string): Promise<ThreadDetail | null> {
  if (user.isDemo) return demoThreadDetail(threadId);

  const gmail = gmailFor(user);
  const t = await gmail.users.threads.get({ userId: "me", id: threadId, format: "full" });
  const all = (t.data.messages ?? []).map((m) => ({
    id: m.id!,
    from: header(m, "From"),
    to: header(m, "To"),
    date: messageDate(m),
    subject: header(m, "Subject"),
    ...parseMessageParts(m.id!, m.payload),
    sent: !!m.labelIds?.includes("SENT"),
    draft: isDraft(m),
  }));
  const only = (draft: boolean) => all.filter((m) => m.draft === draft).map((m): MessageDetail => ({ id: m.id, from: m.from, to: m.to, date: m.date, subject: m.subject, html: m.html, text: m.text, attachments: m.attachments, sent: m.sent }));
  const [messages, drafts] = [only(false), only(true)];
  const unread = (t.data.messages ?? []).some((m) => m.labelIds?.includes("UNREAD"));
  return { threadId, subject: all[0]?.subject || "(no subject)", messages, drafts, unread };
}

// Production hides the text of errors thrown from server actions, so mail
// failures are turned into messages the UI can show and act on.
export function mailErrorMessage(e: unknown): string {
  const err = e as { code?: unknown; status?: number; message?: string };
  const msg = err.message ?? "";
  if (/insufficient authentication scopes/i.test(msg))
    return "This needs Gmail access the app doesn't have yet. Sign out, then use “Reconnect it” on the sign-in page and tick the Gmail permission (“Read, compose and send emails”, or “View and modify”).";
  if (/invalid_grant/i.test(msg))
    return "Your Google sign-in has expired. Sign out, then use “Reconnect it” on the sign-in page.";
  if (/exists or conflicts/i.test(msg)) return "A Gmail label with that name already exists.";
  if (/has not been used|is disabled/i.test(msg))
    return "The Gmail API isn't enabled for this Google Cloud project. Enable it in the Google Cloud Console.";
  if (isRateLimited(e)) return "Gmail asked the app to slow down (too many requests this minute). Try again in a minute.";
  // Anything else (a Gmail hiccup, a timeout, a dropped database connection) is
  // passing: retrying fixes it, and reconnecting Google wouldn't. Only
  // invalid_grant above means the stored Google access has actually gone.
  if (/database|prisma|P10\d\d/i.test(msg)) return `Couldn't reach the app's database. Try again in a moment. (${errorDetail(e)})`;
  return `Couldn't load email from Gmail just now. Try again in a moment. (${errorDetail(e)})`;
}

// A short "why" from Google's response, so the message says what actually went
// wrong (the app is private to its owner, so this is safe to show).
function errorDetail(e: unknown): string {
  const err = e as {
    code?: unknown;
    status?: number;
    message?: string;
    response?: { status?: number; data?: { error?: string | { message?: string; status?: string }; error_description?: string } };
  };
  const status = err.response?.status ?? err.status ?? (typeof err.code === "number" ? err.code : undefined);
  const data = err.response?.data;
  const reason =
    (typeof data?.error === "object" ? data.error.message ?? data.error.status : data?.error) ??
    data?.error_description ??
    (typeof err.code === "string" ? err.code : undefined) ??
    err.message ??
    "unknown error";
  const short = String(reason).replace(/\s+/g, " ").slice(0, 140);
  return status ? `Google said ${status}: ${short}` : short;
}

function summarize(thread: gmail_v1.Schema$Thread): ThreadSummary {
  const all = thread.messages ?? [];
  const { messages, draftOnly } = realMessages(all);
  const first = messages[0];
  const last = messages[messages.length - 1];
  return {
    threadId: thread.id!,
    subject: (first && header(first, "Subject")) || "(no subject)",
    from: last ? header(last, "From") : "",
    snippet: decodeEntities(last?.snippet ?? ""),
    date: last ? messageDate(last) : new Date().toISOString(),
    unread: messages.some((m) => m.labelIds?.includes("UNREAD")),
    messageCount: messages.length,
    labelIds: threadLabelIds(all),
    sent: !draftOnly && !!last?.labelIds?.includes("SENT"),
    historyId: thread.historyId ?? undefined,
  };
}

function header(m: gmail_v1.Schema$Message, name: string) {
  return m.payload?.headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "";
}

function messageDate(m: gmail_v1.Schema$Message) {
  return new Date(Number(m.internalDate ?? Date.now())).toISOString();
}


function decodeEntities(s: string) {
  return s
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

// Conversations the user started recently that aren't in the inbox (a new email
// they sent), newest first, so they can be put on the board like incoming mail.
export async function listStartedByMe(user: User, days = 14): Promise<ThreadSummary[]> {
  if (user.isDemo) return [];
  const me = user.email.toLowerCase();
  const addressOf = (v: string) => (v.match(/<([^>]+)>/)?.[1] ?? v).trim().toLowerCase();
  const gmail = gmailFor(user);
  const res = await gmail.users.threads.list({ userId: "me", q: `in:sent -in:inbox -in:chats -in:trash newer_than:${days}d`, maxResults: 25 });
  const found = await threadsMeta(user, res.data.threads ?? [], (t) => {
    const first = (t?.messages ?? []).find((m) => !m.labelIds?.includes("DRAFT"));
    return t && first && addressOf(header(first, "From")) === me ? summarize(t) : null;
  });
  return found.filter((t): t is ThreadSummary => t !== null);
}

// Sent mail still waiting for an answer: threads from the last few weeks whose
// newest message is the user's own (to someone else). Oldest first.
export type AwaitingReply = { threadId: string; messageId: string; subject: string; to: string[]; date: string; labelIds: string[] };
export async function listAwaitingReply(user: User, days = 30): Promise<AwaitingReply[]> {
  if (user.isDemo) return [];
  const me = user.email.toLowerCase();
  const addressOf = (v: string) => (v.match(/<([^>]+)>/)?.[1] ?? v).trim().toLowerCase();
  const gmail = gmailFor(user);
  const res = await gmail.users.threads.list({ userId: "me", q: `in:sent newer_than:${days}d -in:chats`, maxResults: 50 });
  const found = await threadsMeta(user, res.data.threads ?? [], (t, ref): AwaitingReply | null => {
      const id = typeof ref === "string" ? ref : ref.id!;
      if (!t) return null;
      // Drafts and trashed messages don't count as the last word.
      const msgs = (t.messages ?? []).filter((m) => !m.labelIds?.includes("DRAFT") && !m.labelIds?.includes("TRASH"));
      const last = msgs[msgs.length - 1];
      if (!last || addressOf(header(last, "From")) !== me) return null;
      const to = [header(last, "To"), header(last, "Cc")]
        .join(",")
        .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
        .map((x) => x.trim())
        .filter((x) => x && addressOf(x) !== me);
      if (to.length === 0) return null; // a note to self
      const labelIds = [...new Set(msgs.flatMap((m) => m.labelIds ?? []))];
      return { threadId: id, messageId: last.id!, subject: header(last, "Subject"), to, date: messageDate(last), labelIds };
  });
  return found.filter((x): x is AwaitingReply => x !== null).sort((a, b) => a.date.localeCompare(b.date));
}

import "server-only";
import type { User } from "@prisma/client";
import PostalMime, { type Address as MailAddress } from "postal-mime";
import { boardEmailsFor, markSeen, upsertEmail } from "./board";
import { cardLabelIds, senderAddress } from "./cards";
import { db } from "./db";
import { draftBox, statusOf, type DraftBox, type RawDraft } from "./draftBox";
import { addressesHeader, encodeWords, headerOf, newMessage, readAddresses, readBody, setHeaders, showAddress, signed, versionOf, writeBody, type Address } from "./draftMime";
import type { DraftDetail, DraftInput, DraftProblem, DraftSent, DraftSummary, SendAs } from "./draftTypes";
import { DRAFT_ONLY, isLocalThread } from "./format";
import { listLabels, mailErrorMessage, summarizeThreads } from "./mail";
import { filledFrom, mustChooseFrom, readSendFrom, sendFromFor } from "./sendFrom";
import { isAgentRequest } from "./session";
import type { BoardEmail } from "./types";

// The unsent emails on a card: read, changed and sent straight from Gmail's
// drafts. Every change says which version of the draft it was made from, and is
// refused if Gmail's has moved on. Only the user sends: see sendDraftFor.

const GONE: DraftProblem = { gone: true, error: "This draft isn't in Gmail any more: it was deleted or sent there. Nothing was sent from here." };
const CHANGED: DraftProblem = { changed: true, error: "This draft was changed in Gmail while you had it open. Nothing was saved or sent." };
const IN_HAND: DraftProblem = { error: "This draft is being sent, or already has been." };
const CARD_GONE: DraftProblem = { error: "This draft isn't on this card any more. Reload the page." };

const failed = (e: unknown): DraftProblem => ({ error: mailErrorMessage(e).replace("Couldn't load email from Gmail just now.", "Gmail didn't accept that.") });

type OnCard = { card: BoardEmail; rowId: string; threadIds: string[]; sendFrom: string[]; ruled: boolean }; // ruled: the user set the address for its label

// A card, every thread on it (ones holding only a draft too), and its address.
async function onCard(user: User, cardId: string): Promise<OnCard | null> {
  const find = () => db.email.findUnique({ where: { userId_threadId: { userId: user.id, threadId: cardId } }, select: { id: true, parentId: true, historyId: true, threads: { select: { threadId: true } } } });
  let row = await find();
  // Only just opened: the app may not have its labels yet, and they decide the address.
  const live = !isLocalThread(cardId) && !row?.historyId ? await summarizeThreads(user, [cardId]) : [];
  if (!row && live.length) {
    await upsertEmail(user.id, live[0]);
    row = await find();
  }
  if (!row || row.parentId) return null;
  const [card] = await boardEmailsFor(user.id, live, live.length ? [] : [cardId]);
  const set = await cardAddress(user, cardLabelIds(card));
  return { card, rowId: row.id, threadIds: [cardId, ...row.threads.map((t) => t.threadId)].filter((t) => !isLocalThread(t)), sendFrom: set.length ? set : await usualAddress(user, card), ruled: set.length > 0 };
}

async function cardAddress(user: User, labelIds: string[]): Promise<string[]> {
  const rules = readSendFrom(user.sendFrom);
  if (!Object.keys(rules).length) return [];
  const names = new Map((await listLabels(user)).map((l) => [l.id, l.name]));
  return sendFromFor(labelIds, (id) => names.get(id), rules).map((a) => a.toLowerCase());
}

// With no address set for the card's labels: the one the user last sent from on the
// card, else under its label, else under the label above that. None if never.
async function usualAddress(user: User, card: BoardEmail): Promise<string[]> {
  try {
    const mine = (await draftBox(user).addresses()).map((a) => a.address);
    if (mine.length < 2) return mine;
    const isMine = (e: { from: string }) => mine.includes(senderAddress(e.from));
    // An email that's only a draft hasn't been sent from anywhere.
    const last = [card, ...card.threads].filter((t) => !t.labelIds.includes(DRAFT_ONLY) && isMine(t)).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))[0];
    if (last) return [senderAddress(last.from)];
    const labels = await listLabels(user);
    const on = new Set(cardLabelIds(card));
    const paths = labels.filter((l) => l.id.startsWith("Label_") && on.has(l.id)).map((l) => l.name.split("/")).sort((a, b) => b.length - a.length);
    const tried = new Set<string>();
    for (const path of paths)
      for (let n = path.length; n > 0; n--) {
        const name = path.slice(0, n).join("/");
        if (tried.has(name)) continue;
        tried.add(name);
        const ids = labels.filter((l) => l.name === name || l.name.startsWith(`${name}/`)).map((l) => l.id);
        const rows = await db.email.findMany({
          where: { userId: user.id, labelIds: { hasSome: ids }, NOT: { labelIds: { has: DRAFT_ONLY } }, OR: mine.map((a) => ({ from: { contains: a, mode: "insensitive" as const } })) },
          orderBy: { date: "desc" },
          take: 10,
          select: { from: true },
        });
        const hit = rows.find(isMine);
        if (hit) return [senderAddress(hit.from)];
      }
  } catch (e) {
    console.error("usualAddress failed", e); // only a guess: without it the draft's own address is used
  }
  return [];
}

const isNewThread = async (user: User, threadId: string) =>
  !!(await db.email.findFirst({ where: { userId: user.id, threadId, labelIds: { has: DRAFT_ONLY } }, select: { id: true } }));

// `settle`: an email that was only a draft no longer is one (sent or deleted in
// Gmail), so the card should be looked up again.
export async function cardDrafts(user: User, cardId: string): Promise<{ drafts: DraftSummary[]; settle: boolean }> {
  const on = await onCard(user, cardId);
  if (!on || !on.threadIds.length) return { drafts: [], settle: false };
  const box = draftBox(user);
  const all = await box.list();
  const only = new Set((await db.email.findMany({ where: { userId: user.id, threadId: { in: on.threadIds }, labelIds: { has: DRAFT_ONLY } }, select: { threadId: true } })).map((r) => r.threadId));
  const here = all.filter((d) => on.threadIds.includes(d.threadId));
  const drafts = await Promise.all(here.map((d) => summaryOf(box, d, only.has(d.threadId))));
  return { drafts: drafts.filter((d) => d !== null).sort((a, b) => b.date.localeCompare(a.date)), settle: [...only].some((t) => !here.some((d) => d.threadId === t)) };
}

async function summaryOf(box: DraftBox, d: { id: string; messageId: string; threadId: string }, isNew: boolean): Promise<DraftSummary | null> {
  const h = await box.head(d.id);
  return h && { ...d, from: senderAddress(h.from), to: h.to, subject: h.subject, snippet: h.snippet, date: h.date, isNew };
}

// Drafts not on any card (this one included), newest first, to attach to it.
export async function looseDrafts(user: User, cardId: string): Promise<DraftSummary[]> {
  const box = draftBox(user);
  const [on, listed] = await Promise.all([onCard(user, cardId), box.list()]);
  const all = listed.filter((d) => !on?.threadIds.includes(d.threadId));
  const taken = new Set(
    (
      await db.email.findMany({
        where: { userId: user.id, threadId: { in: all.map((d) => d.threadId) }, OR: [{ parentId: { not: null } }, { placements: { some: {} } }, { threads: { some: {} } }] },
        select: { threadId: true },
      })
    ).map((r) => r.threadId),
  );
  const out = await Promise.all(all.filter((d) => !taken.has(d.threadId)).slice(0, 25).map((d) => summaryOf(box, d, false)));
  return out.filter((d) => d !== null).sort((a, b) => b.date.localeCompare(a.date));
}

// ---------- one draft ----------

const bytes = (raw: string) => new Uint8Array(Buffer.from(raw, "latin1"));
const people = (list: MailAddress[] | undefined): Address[] =>
  (list ?? []).flatMap((a) => (a.group ? a.group.map((g) => ({ name: g.name ?? "", address: g.address ?? "" })) : [{ name: a.name ?? "", address: a.address ?? "" }])).filter((a) => a.address);
const shown = (list: MailAddress[] | undefined) => people(list).map(showAddress).join(", ");

async function readRaw(raw: string) {
  const m = await PostalMime.parse(bytes(raw));
  return { from: m.from?.address?.toLowerCase() ?? "", to: shown(m.to), cc: shown(m.cc), bcc: shown(m.bcc), subject: m.subject ?? "", files: m.attachments };
}

// Pictures in the text show as themselves; the page puts back what they were called (data-cid) when saving.
const PICTURES_MAX = 1_200_000; // each of the text and the quote: Vercel's answers stop at 4.5 MB
const BLANK = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
function withPictures(html: string, files: Awaited<ReturnType<typeof readRaw>>["files"], used: Set<string>): string {
  let room = PICTURES_MAX;
  return html.replace(/\bsrc\s*=\s*(["']?)cid:([^"'\s>]+)\1/gi, (_, _q, ref: string) => {
    let id = ref;
    try {
      id = decodeURIComponent(ref);
    } catch {}
    const f = files.find((x) => x.contentId?.replace(/^<|>$/g, "") === id);
    if (f) used.add(id);
    const data = f && typeof f.content !== "string" ? Buffer.from(new Uint8Array(f.content)) : null;
    const fits = !!data && /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(f!.mimeType) && data.length <= room;
    if (fits) room -= data!.length;
    return `src="${fits ? `data:${f!.mimeType};base64,${data!.toString("base64")}` : BLANK}" data-cid="${ref}"`;
  });
}

async function detailOf(user: User, on: OnCard, d: RawDraft, addresses: SendAs[]): Promise<DraftDetail> {
  const m = await readRaw(d.raw);
  const body = readBody(d.raw);
  const used = new Set<string>();
  const rich = body.format === "html";
  const own = rich ? withPictures(body.own, m.files, used) : body.own;
  const quoted = rich ? withPictures(body.quoted, m.files, used) : body.quoted;
  return {
    id: d.id,
    threadId: d.threadId,
    version: versionOf(d.messageId, d.raw),
    from: m.from,
    to: m.to,
    cc: m.cc,
    bcc: m.bcc,
    subject: m.subject,
    isNew: await isNewThread(user, d.threadId),
    format: body.format,
    own,
    quoted,
    files: m.files
      .filter((f) => !f.contentId || !used.has(f.contentId.replace(/^<|>$/g, "")))
      .map((f) => ({ name: f.filename || "attachment", size: typeof f.content === "string" ? f.content.length : f.content.byteLength })),
    sendFrom: on.sendFrom,
    addresses,
  };
}

export async function openDraftFor(user: User, cardId: string, draftId: string): Promise<{ draft: DraftDetail } | DraftProblem> {
  try {
    const box = draftBox(user);
    const [on, d, addresses] = await Promise.all([onCard(user, cardId), box.get(draftId), box.addresses()]);
    if (!d) return GONE;
    if (!on || !on.threadIds.includes(d.threadId)) return CARD_GONE;
    return { draft: await detailOf(user, on, d, addresses) };
  } catch (e) {
    console.error("openDraft failed", e);
    return failed(e);
  }
}

// The draft as it is in Gmail this moment, if it's still the one the user has open.
async function current(user: User, box: DraftBox, cardId: string, draftId: string, version: string) {
  const [on, d] = await Promise.all([onCard(user, cardId), box.get(draftId)]);
  if (!d) return { problem: GONE };
  if (!on || !on.threadIds.includes(d.threadId)) return { problem: CARD_GONE };
  if (versionOf(d.messageId, d.raw) !== version) return { problem: CHANGED };
  return { on, d };
}

const beingSent = (userId: string, draftId: string) => db.draftSend.findUnique({ where: { userId_draftId: { userId, draftId } } });

// The draft with the user's changes in. Only what they changed is touched.
async function composed(user: User, box: DraftBox, d: RawDraft, v: Pick<DraftInput, "to" | "cc" | "bcc" | "subject" | "own" | "from">): Promise<{ raw: string; recipients: number; draftFrom: string } | DraftProblem> {
  const was = await readRaw(d.raw);
  const set: Record<string, string> = {};
  let recipients = 0;
  for (const [name, now, before] of [
    ["To", v.to, was.to],
    ["Cc", v.cc, was.cc],
    ["Bcc", v.bcc, was.bcc],
  ] as const) {
    const { list, bad } = readAddresses(now);
    if (bad) return { error: `“${bad.slice(0, 80)}” in ${name} isn't an email address.` };
    recipients += list.length;
    if (now.trim() !== before) set[name] = addressesHeader(list);
  }
  if (v.subject.trim() !== was.subject.trim()) set.Subject = encodeWords(v.subject.replace(/[\x00-\x1f\x7f]+/g, " ").trim());
  if (v.from) {
    const find = (l: SendAs[]) => l.find((a) => a.address === v.from.toLowerCase());
    const mine = find(await box.addresses()) ?? find(await box.addresses(true));
    if (!mine) return { error: `Gmail isn't set up to send from ${v.from}. Add it in Gmail's settings (Accounts, “Send mail as”).` };
    if (mine.address !== was.from) set.From = addressesHeader([{ name: mine.name, address: mine.address }]);
  }
  let raw = d.raw;
  if (v.own !== undefined) {
    if (readBody(raw).format === "locked") return { error: "This draft's text can only be edited in Gmail." };
    raw = writeBody(raw, v.own);
  }
  return { raw: Object.keys(set).length ? setHeaders(raw, set) : raw, recipients, draftFrom: was.from };
}

// Gmail put it in another conversation (a new subject can do that): the card follows it.
async function keepOnCard(user: User, on: OnCard, from: string, to: string, subject: string) {
  if (from === to || on.threadIds.includes(to)) return;
  const row = { subject, from: user.email, snippet: "", date: new Date(), labelIds: [DRAFT_ONLY] };
  await db.email.upsert({
    where: { userId_threadId: { userId: user.id, threadId: to } },
    create: { userId: user.id, threadId: to, parentId: on.rowId, lastSeenAt: row.date, ...row },
    update: { parentId: on.rowId },
  });
  await forgetEmpty(user, from);
}

// A thread that was only ever a draft, now gone from it: nothing left to show.
const forgetEmpty = (user: User, threadId: string) => db.email.deleteMany({ where: { userId: user.id, threadId, parentId: { not: null }, labelIds: { has: DRAFT_ONLY } } });

export async function saveDraftFor(user: User, v: DraftInput): Promise<{ draft: DraftDetail } | DraftProblem> {
  try {
    const box = draftBox(user);
    if (await beingSent(user.id, v.draftId)) return IN_HAND;
    const c = await composedFrom(user, box, v);
    if ("error" in c) return c;
    const { threadId } = await box.update(v.draftId, c.raw, c.d.threadId);
    await keepOnCard(user, c.on, c.d.threadId, threadId, v.subject);
    return await openDraftFor(user, v.cardId, v.draftId);
  } catch (e) {
    console.error("saveDraft failed", e);
    return statusOf(e) === 404 ? GONE : failed(e);
  }
}

async function composedFrom(user: User, box: DraftBox, v: DraftInput) {
  const now = await current(user, box, v.cardId, v.draftId, v.version);
  if (now.problem) return now.problem;
  const c = await composed(user, box, now.d, v);
  return "error" in c ? c : { ...c, ...now };
}

export async function deleteDraftFor(user: User, cardId: string, draftId: string, version: string): Promise<{ deleted: true } | DraftProblem> {
  try {
    const box = draftBox(user);
    if (await beingSent(user.id, draftId)) return IN_HAND;
    const now = await current(user, box, cardId, draftId, version);
    if (now.problem) return now.problem;
    await box.remove(draftId);
    await forgetEmpty(user, now.d.threadId);
    return { deleted: true };
  } catch (e) {
    console.error("deleteDraft failed", e);
    return statusOf(e) === 404 ? GONE : failed(e);
  }
}

// ---------- sending ----------

const SETTLE_MS = 2 * 60_000; // by then a send that never answered has gone or never will

// Taken before Gmail is asked, by one click only. A send that never answered can
// be taken over once it has had time to land.
async function claim(userId: string, draftId: string): Promise<{ id: string; again: boolean } | { sent: boolean }> {
  const made = await db.draftSend.createMany({ data: [{ userId, draftId }], skipDuplicates: true });
  const row = (await beingSent(userId, draftId))!;
  if (made.count) return { id: row.id, again: false };
  if (row.status !== "sent" && Date.now() - row.startedAt.getTime() > SETTLE_MS) {
    const taken = await db.draftSend.updateMany({ where: { id: row.id, startedAt: row.startedAt, status: row.status }, data: { startedAt: new Date(), status: "sending" } });
    if (taken.count) return { id: row.id, again: true };
  }
  return { sent: row.status === "sent" };
}

// Send what's on the user's screen. For the page only: an agent is refused.
export async function sendDraftFor(user: User, v: DraftInput): Promise<DraftSent | DraftProblem> {
  if (isAgentRequest()) return { error: "Only the user can send an email. Save it as a draft for them to send." };
  const box = draftBox(user);
  const held = await claim(user.id, v.draftId);
  if (!("id" in held))
    return held.sent ? { error: "This email has already been sent. It wasn't sent again." } : { error: "This email is already being sent. Give it a minute, then look at the card before trying again." };
  // Put back as it was found: a first try is forgotten, an unconfirmed one stays so.
  const release = () => (held.again ? db.draftSend.updateMany({ where: { id: held.id }, data: { status: "unsure", startedAt: new Date(0) } }) : db.draftSend.deleteMany({ where: { id: held.id } }));

  let ready: Exclude<Awaited<ReturnType<typeof composedFrom>>, DraftProblem>;
  try {
    const c = await composedFrom(user, box, v);
    const problem = "error" in c ? c : c.recipients === 0 ? { error: "Add someone to send it to." } : !v.from || (mustChooseFrom(c.on.sendFrom, c.draftFrom) && !v.fromChosen) || (!v.fromChosen && v.from.toLowerCase() !== filledFrom(c.on.sendFrom, c.draftFrom)) ? { error: "Choose the address it goes from first." } : null;
    if (held.again && problem?.gone) {
      await db.draftSend.updateMany({ where: { id: held.id }, data: { status: "sent" } });
      return { gone: true, error: "It has gone from your drafts, so the first try most likely sent it. It wasn't sent again: check the conversation." };
    }
    if (problem || "error" in c) {
      await release();
      return problem ?? (c as DraftProblem);
    }
    ready = c;
  } catch (e) {
    console.error("sendDraft: getting ready failed", e);
    await release();
    return failed(e);
  }

  const startedAt = new Date();
  let gone: { id: string | null; threadId: string };
  try {
    gone = await box.send(v.draftId, ready.raw, ready.d.threadId);
  } catch (e) {
    console.error("sendDraft failed", e);
    const status = statusOf(e);
    // Gmail said no: it hasn't gone.
    if (status && status >= 400 && status < 500 && status !== 408) {
      await release();
      return status === 404 ? GONE : failed(e);
    }
    // No clear answer. A draft that's been sent is no longer a draft.
    const still = await box.get(v.draftId).then((d) => !!d, () => null);
    if (still !== false) {
      await db.draftSend.updateMany({ where: { id: held.id }, data: { status: "unsure", startedAt } });
      return { error: "Gmail didn't confirm that it went. Your text is still here. Wait two minutes, then press Send again: if it did go, it won't be sent twice." };
    }
    gone = { id: await box.sentSince(ready.d.threadId, startedAt).catch(() => null), threadId: ready.d.threadId };
  }

  // It has gone: nothing from here on may say otherwise.
  const wanted = v.from.toLowerCase();
  let note = gone.id ? undefined : "Gmail didn't confirm it, but the draft has gone from your drafts: check it's in the conversation.";
  let from = wanted;
  try {
    await db.draftSend.updateMany({ where: { id: held.id }, data: { status: "sent", messageId: gone.id } });
    await keepOnCard(user, ready.on, ready.d.threadId, gone.threadId, v.subject);
    const m = gone.id ? await box.sent(gone.id).catch(() => null) : null;
    if (m?.from) from = senderAddress(m.from);
    if (from !== wanted) note = `Gmail sent it from ${from}, not ${wanted}. Check that address in Gmail's settings (Accounts, “Send mail as”).`;
    const row = await db.email.findUnique({ where: { userId_threadId: { userId: user.id, threadId: gone.threadId } }, select: { labelIds: true } });
    await db.email.updateMany({
      where: { userId: user.id, threadId: gone.threadId },
      data: {
        from: m?.from || wanted,
        snippet: m?.snippet ?? "",
        date: new Date(m?.date ?? Date.now()),
        labelIds: [...new Set([...(row?.labelIds ?? []).filter((l) => l !== DRAFT_ONLY), "SENT"])],
        historyId: null, // Gmail is asked again
        ...(row?.labelIds.includes(DRAFT_ONLY) ? { subject: v.subject.trim() || "(no subject)" } : {}),
      },
    });
    await markSeen(user.id, { threadIds: [gone.threadId] }); // answered
  } catch (e) {
    console.error("sendDraft: sent, but the card wasn't updated", e);
    note ??= "It was sent, but the card couldn't be updated. Reload the page.";
  }
  return { sent: true, from, threadId: gone.threadId, note };
}

// ---------- for agents: a draft written for the user to send ----------

export type AgentDraft = { cardId: string; draftId?: string; version?: string; threadId?: string; to?: string; cc?: string; subject?: string; body?: string };

export async function agentDraft(
  user: User,
  v: AgentDraft,
  attach: (threadId: string, subject: string) => Promise<string | undefined>,
): Promise<{ id: string; version: string; from: string; to: string; subject: string; sendFrom: string[]; warning?: string } | { error: string }> {
  try {
    const box = draftBox(user);
    const on = await onCard(user, v.cardId);
    if (!on) return { error: `No card ${v.cardId}.` };
    const addresses = await box.addresses();
    const right = on.sendFrom.length === 1 ? addresses.find((a) => a.address === on.sendFrom[0]) : undefined;
    const usual = addresses.find((a) => a.isDefault) ?? addresses[0]; // what Gmail uses when none is given
    let id = v.draftId;
    let warning: string | undefined;
    if (id) {
      if (await beingSent(user.id, id)) return { error: IN_HAND.error };
      const d = await box.get(id);
      if (!d) return { error: "That draft isn't in Gmail any more: it was sent or deleted." };
      if (!on.threadIds.includes(d.threadId)) return { error: "That draft isn't on this card." };
      const version = versionOf(d.messageId, d.raw);
      if (!v.version || (v.version !== version && v.version !== d.messageId))
        return { error: "Nothing was saved: the draft has changed since you read it (the user may have edited it), or no version was given. Read it again with read_email, and keep what the user wrote." };
      const was = await readRaw(d.raw);
      // An address only worked out from past mail doesn't replace one the user may have picked.
      const from = on.ruled ? (right?.address ?? "") : "";
      const rich = readBody(d.raw).format === "html";
      const words = v.body === undefined ? undefined : signed(v.body, addresses.find((a) => a.address === (from || was.from))?.signature);
      const c = await composed(user, box, d, { to: v.to ?? was.to, cc: v.cc ?? was.cc, bcc: was.bcc, subject: v.subject ?? was.subject, own: rich ? words?.html : words?.text, from });
      if ("error" in c) return { error: c.error };
      const { threadId } = await box.update(id, c.raw, d.threadId);
      await keepOnCard(user, on, d.threadId, threadId, v.subject ?? was.subject);
    } else {
      if (!v.body?.trim()) return { error: "Give the email's text in body." };
      if (v.threadId && !on.threadIds.includes(v.threadId)) return { error: "That thread isn't on this card." };
      const reply = v.threadId ? await box.replyTo(v.threadId) : null;
      if (v.threadId && !reply) return { error: "That thread has nothing to reply to." };
      const base = v.subject?.trim() || (reply ? (/^re:/i.test(reply.subject) ? reply.subject : `Re: ${reply.subject}`) : "");
      if (!base) return { error: "Give a subject." };
      const to = readAddresses(v.to ?? reply?.to ?? "");
      const cc = readAddresses(v.cc ?? "");
      const bad = to.bad ?? cc.bad;
      if (bad) return { error: `“${bad.slice(0, 80)}” isn't an email address.` };
      const raw = newMessage({
        ...signed(v.body, (right ?? usual)?.signature),
        headers: {
          ...(right ? { From: addressesHeader([{ name: right.name, address: right.address }]) } : {}),
          To: addressesHeader(to.list),
          Cc: addressesHeader(cc.list),
          Subject: encodeWords(base.replace(/[\x00-\x1f\x7f]+/g, " ")),
          ...(reply?.messageId ? { "In-Reply-To": reply.messageId, References: [reply.references, reply.messageId].filter(Boolean).join(" ") } : {}),
        },
      });
      const made = await box.create(raw, v.threadId);
      id = made.id;
      if (!on.threadIds.includes(made.threadId)) {
        const err = await attach(made.threadId, base);
        if (err) warning = `The draft is in Gmail but couldn't be put on the card: ${err}`;
      }
    }
    const d = await box.get(id);
    if (!d) return { error: "The draft was saved, then went from Gmail." };
    const now = await readRaw(d.raw);
    return { id, version: versionOf(d.messageId, d.raw), from: now.from, to: now.to, subject: now.subject || headerOf(d.raw, "Subject"), sendFrom: on.sendFrom, warning };
  } catch (e) {
    console.error("agentDraft failed", e);
    return failed(e);
  }
}

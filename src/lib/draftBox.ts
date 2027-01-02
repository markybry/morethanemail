import "server-only";
import type { User } from "@prisma/client";
import type { gmail_v1 } from "googleapis";
import { Readable } from "stream";
import { demoDraftBox } from "./demo-drafts";
import type { SendAs } from "./draftTypes";
import { gmailFor } from "./google";

// Gmail's drafts, as they are there: nothing of them is kept in the app. In demo
// mode they're samples in memory, and sending only pretends.

export type RawDraft = { id: string; messageId: string; threadId: string; raw: string }; // raw: the email as bytes, one per character
export type DraftHead = { from: string; to: string; subject: string; snippet: string; date: string };
export type SentMessage = { id: string; threadId: string; from: string; snippet: string; date: string };

export interface DraftBox {
  list(): Promise<{ id: string; messageId: string; threadId: string }[]>;
  head(id: string): Promise<DraftHead | null>;
  get(id: string): Promise<RawDraft | null>;
  create(raw: string, threadId?: string): Promise<{ id: string; threadId: string }>;
  update(id: string, raw: string, threadId: string): Promise<{ threadId: string }>;
  remove(id: string): Promise<void>;
  send(id: string, raw: string, threadId: string): Promise<{ id: string; threadId: string }>;
  sent(messageId: string): Promise<SentMessage | null>;
  sentSince(threadId: string, since: Date): Promise<string | null>; // a message of the user's in the thread since then
  replyTo(threadId: string): Promise<{ messageId: string; references: string; subject: string; to: string } | null>;
  addresses(fresh?: boolean): Promise<SendAs[]>;
}

export const statusOf = (e: unknown): number | undefined => {
  const err = e as { status?: unknown; code?: unknown; response?: { status?: unknown } };
  const n = Number(err?.response?.status ?? err?.status ?? err?.code);
  return Number.isFinite(n) && n >= 100 ? n : undefined;
};
const orNull = async <T,>(p: Promise<T>): Promise<T | null> =>
  p.catch((e) => {
    if (statusOf(e) === 404) return null;
    throw e;
  });

const header = (m: gmail_v1.Schema$Message | undefined, name: string) => m?.payload?.headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "";
const when = (m: gmail_v1.Schema$Message | undefined) => new Date(Number(m?.internalDate ?? Date.now())).toISOString();
const plain = (s: string) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

// Big ones (attachments) go as an upload: Gmail's JSON calls stop at a few MB.
const UPLOAD_OVER = 3_000_000;
function message(raw: string, threadId?: string) {
  const bytes = Buffer.from(raw, "latin1");
  return bytes.length > UPLOAD_OVER
    ? { message: { threadId }, media: { mimeType: "message/rfc822", body: Readable.from([bytes]) } }
    : { message: { threadId, raw: bytes.toString("base64url") } };
}

const ADDRESSES_TTL = 10 * 60_000;
const addressCache = new Map<string, { list: SendAs[]; at: number }>();

export function draftBox(user: User): DraftBox {
  if (user.isDemo) return demoDraftBox(user);
  const { users } = gmailFor(user);
  const me = { userId: "me" };
  return {
    async list() {
      const out: { id: string; messageId: string; threadId: string }[] = [];
      let pageToken: string | undefined;
      do {
        const res = await users.drafts.list({ ...me, maxResults: 500, pageToken });
        for (const d of res.data.drafts ?? []) if (d.id && d.message?.id && d.message.threadId) out.push({ id: d.id, messageId: d.message.id, threadId: d.message.threadId });
        pageToken = res.data.nextPageToken ?? undefined;
      } while (pageToken && out.length < 2000);
      return out;
    },
    async head(id) {
      const res = await orNull(users.drafts.get({ ...me, id, format: "metadata" }));
      const m = res?.data.message ?? undefined;
      return res && { from: header(m, "From"), to: header(m, "To"), subject: header(m, "Subject"), snippet: plain(m?.snippet ?? ""), date: when(m) };
    },
    async get(id) {
      const res = await orNull(users.drafts.get({ ...me, id, format: "raw" }));
      const m = res?.data.message;
      return m?.id && m.threadId ? { id, messageId: m.id, threadId: m.threadId, raw: Buffer.from(m.raw ?? "", "base64url").toString("latin1") } : null;
    },
    async create(raw, threadId) {
      const { message: msg, media } = message(raw, threadId);
      const res = await users.drafts.create({ ...me, requestBody: { message: msg }, media });
      return { id: res.data.id!, threadId: res.data.message!.threadId! };
    },
    async update(id, raw, threadId) {
      const { message: msg, media } = message(raw, threadId);
      const res = await users.drafts.update({ ...me, id, requestBody: { id, message: msg }, media });
      return { threadId: res.data.message?.threadId ?? threadId };
    },
    async remove(id) {
      await users.drafts.delete({ ...me, id });
    },
    async send(id, raw, threadId) {
      const { message: msg, media } = message(raw, threadId);
      // Never tried again by itself: an unanswered send may have gone.
      const res = await users.drafts.send({ ...me, requestBody: { id, message: msg }, media }, { retry: false, timeout: 60_000 });
      return { id: res.data.id!, threadId: res.data.threadId ?? threadId };
    },
    async sent(messageId) {
      const res = await orNull(users.messages.get({ ...me, id: messageId, format: "metadata", metadataHeaders: ["From"] }));
      const m = res?.data;
      return m ? { id: messageId, threadId: m.threadId ?? "", from: header(m, "From"), snippet: plain(m.snippet ?? ""), date: when(m) } : null;
    },
    async sentSince(threadId, since) {
      const res = await orNull(users.threads.get({ ...me, id: threadId, format: "minimal" }));
      const hit = (res?.data.messages ?? []).filter((m) => m.labelIds?.includes("SENT") && Number(m.internalDate) >= since.getTime() - 60_000).pop();
      return hit?.id ?? null;
    },
    async replyTo(threadId) {
      const res = await orNull(users.threads.get({ ...me, id: threadId, format: "metadata", metadataHeaders: ["Message-ID", "References", "Subject", "From", "To", "Reply-To"] }));
      const last = (res?.data.messages ?? []).filter((m) => !m.labelIds?.includes("DRAFT") && !m.labelIds?.includes("TRASH")).pop();
      if (!last) return null;
      const to = last.labelIds?.includes("SENT") ? header(last, "To") : header(last, "Reply-To") || header(last, "From");
      return { messageId: header(last, "Message-ID"), references: header(last, "References"), subject: header(last, "Subject"), to };
    },
    async addresses(fresh) {
      const hit = addressCache.get(user.id);
      if (!fresh && hit && Date.now() - hit.at < ADDRESSES_TTL) return hit.list;
      const res = await users.settings.sendAs.list(me);
      // Only ones Gmail will really send from: it swaps in the default for an unverified one.
      const list = (res.data.sendAs ?? [])
        .filter((a) => a.sendAsEmail && (a.isPrimary || a.verificationStatus === "accepted"))
        .map((a) => ({ address: a.sendAsEmail!.toLowerCase(), name: a.displayName || user.name || "", isDefault: !!a.isDefault, signature: a.signature || undefined }));
      if (addressCache.size > 500) addressCache.clear();
      addressCache.set(user.id, { list, at: Date.now() });
      return list;
    },
  };
}

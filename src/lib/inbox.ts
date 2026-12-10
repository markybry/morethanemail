import type { BoardEmail } from "./types";
import type { MailSearch } from "./mail";
import { cached, isFresh, remember } from "./clientCache";
import { cardLabelIds, hasOwnLabel, senderAddress } from "./cards";
import { fetchInboxTriage, fetchSentStarted } from "./reads";

// The Inbox's mail, shared by the Inbox view and the app's quiet fetch when it
// opens (so the sidebar's count is live and the Inbox shows mail at once).

export const INBOX_CACHE = "inbox:list";
// An email dragged out of the Inbox (a browser drag). Dropped on a label in the
// sidebar, the sidebar says so with TRIAGE_DROP and the Inbox asks: archive or track?
export const TRIAGE_DRAG = "application/x-mte-triage";
export const TRIAGE_DROP = "mte:triage-drop";
export type TriageDrop = { threadId: string; labelId: string };
export type InboxData = { list: BoardEmail[]; sent: BoardEmail[]; more: MailSearch[] };

// Gmail's tabs whose mail stays out unless there's a reason (Updates always comes in).
export const OTHER_TABS = ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_FORUMS"];

// Promotions/Social/Forums mail with no reason to see it (starred, labelled, a safe sender).
export const inTray = (e: BoardEmail, allowed: Set<string>) => {
  const ids = cardLabelIds(e);
  return ids.some((id) => OTHER_TABS.includes(id)) && !ids.includes("STARRED") && !hasOwnLabel(e) && !allowed.has(senderAddress(e.from));
};

// Still to triage: not on the board, not archived, not on another card, not a
// ticket, not from an ignored sender, not tray mail.
export const toTriage = (e: BoardEmail | undefined, ignored: Set<string>, allowed: Set<string>): e is BoardEmail =>
  !!e && !e.local && !e.hidden && !e.done && !e.partOf && !e.homeId && !ignored.has(senderAddress(e.from)) && !inTray(e, allowed);

export const cachedInbox = () => cached<InboxData>(INBOX_CACHE);
export const inboxIsFresh = (ms: number) => isFresh(INBOX_CACHE, ms);

// One fetch at a time: the view and the quiet fetch share it if they overlap.
let inflight: Promise<{ data?: InboxData; error?: string }> | null = null;
export function loadInbox(): Promise<{ data?: InboxData; error?: string }> {
  inflight ??= (async () => {
    try {
      const [res, s] = await Promise.all([fetchInboxTriage(), fetchSentStarted().catch(() => ({ emails: [] as BoardEmail[] }))]);
      if (res.error) return { error: res.error };
      const data = { list: res.emails, sent: s.emails ?? [], more: res.more ?? [] };
      remember(INBOX_CACHE, data, true);
      return { data };
    } catch {
      return { error: "Couldn't reach Gmail. Check your connection." };
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

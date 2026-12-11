import type { BoardEmail, CardThread, TaskDTO } from "./types";
import { gmailLink, isLocalThread, isOverdue } from "./format";

// Every label on any of the card's threads.
export const cardLabelIds = (e: BoardEmail): string[] => [...new Set([e.labelIds, ...e.threads.map((t) => t.labelIds)].flat())];

// Has one of the user's own labels (not just Inbox, Sent…): only those are filed.
export const hasOwnLabel = (e: BoardEmail) => cardLabelIds(e).some((id) => id.startsWith("Label_"));

// The card's newest message, whichever thread it is in.
export const latestThread = (e: BoardEmail): CardThread | Pick<BoardEmail, "from" | "snippet" | "date"> => e.threads[0] ?? e;

// When the card last had mail: its newest message across all its threads.
export const cardDate = (e: BoardEmail): string =>
  e.threads.reduce((max, t) => (t.date > max ? t.date : max), e.date ?? "");

// Newest first, for the first column.
export const byCardDate = (a: BoardEmail | undefined, b: BoardEmail | undefined) =>
  (b ? cardDate(b) : "").localeCompare(a ? cardDate(a) : "");

// "Sarah Chen <sarah@acme.co>" -> "sarah@acme.co"
export const senderAddress = (from: string) => (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();

// Where the card's newest email is in Gmail; null for a ticket with no email.
// Most of the work happens there: the app is for a quick read and sorting.
export const gmailLinkOf = (e: BoardEmail): string | null => {
  const t = e.threads.find((x) => !isLocalThread(x.threadId))?.threadId ?? (isLocalThread(e.threadId) ? null : e.threadId);
  return t ? gmailLink(t) : null;
};

// Open it there, in a new tab. Says whether there was an email to open.
export function openInGmail(e: BoardEmail): boolean {
  const url = gmailLinkOf(e);
  if (!url) return false;
  window.getSelection()?.removeAllRanges(); // a double-click selects a word on its way
  window.open(url, "_blank", "noopener");
  return true;
}

// A card's next action: the first open task in the card's own order.
export const nextAction = (tasks: TaskDTO[]) => tasks.find((t) => !t.done);

// Waiting on the user: new from the Inbox and not opened yet, someone else has
// replied since they last looked, or an open task is past due. Such cards go
// to the top of their list.
export const awaitingAction = (e: BoardEmail | undefined, fromMe: boolean): boolean =>
  !!e && (e.fresh || (e.newReply && !e.local && !fromMe) || e.tasks.some((t) => !t.done && !!t.dueDate && isOverdue(t.dueDate, t.dueTime)));

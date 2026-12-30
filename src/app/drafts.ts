"use server";

import type { BoardEmail } from "@/lib/types";
import type { DraftDetail, DraftInput, DraftProblem, DraftSent, DraftSummary } from "@/lib/draftTypes";
import { cardDrafts, deleteDraftFor, looseDrafts, openDraftFor, saveDraftFor, sendDraftFor } from "@/lib/drafts";
import { mailErrorMessage, summarizeThreads } from "@/lib/mail";
import { requireUser } from "@/lib/session";
import { addThreadToCard } from "./actions";

// The drafts on a card, for the page. Gmail holds them; see lib/drafts.

export async function fetchDrafts(cardId: string): Promise<{ drafts: DraftSummary[]; settle: boolean; error?: string }> {
  const user = await requireUser();
  try {
    return await cardDrafts(user, String(cardId));
  } catch (e) {
    console.error("fetchDrafts failed", e);
    return { drafts: [], settle: false, error: mailErrorMessage(e) };
  }
}

export async function fetchLooseDrafts(cardId: string): Promise<{ drafts: DraftSummary[]; error?: string }> {
  const user = await requireUser();
  try {
    return { drafts: await looseDrafts(user, String(cardId)) };
  } catch (e) {
    console.error("fetchLooseDrafts failed", e);
    return { drafts: [], error: mailErrorMessage(e) };
  }
}

export async function openDraft(cardId: string, draftId: string): Promise<{ draft: DraftDetail } | DraftProblem> {
  return openDraftFor(await requireUser(), String(cardId), String(draftId));
}

// Only the fields expected, as text: this comes from a browser.
const clean = (v: DraftInput): DraftInput => ({
  cardId: String(v.cardId),
  draftId: String(v.draftId),
  version: String(v.version),
  to: String(v.to),
  cc: String(v.cc),
  bcc: String(v.bcc),
  subject: String(v.subject),
  own: v.own === undefined ? undefined : String(v.own),
  from: String(v.from),
  fromChosen: v.fromChosen === true,
});

export async function saveDraft(v: DraftInput): Promise<{ draft: DraftDetail } | DraftProblem> {
  return saveDraftFor(await requireUser(), clean(v));
}

export async function sendDraft(v: DraftInput): Promise<DraftSent | DraftProblem> {
  return sendDraftFor(await requireUser(), clean(v));
}

export async function deleteDraft(cardId: string, draftId: string, version: string): Promise<{ deleted: true } | DraftProblem> {
  return deleteDraftFor(await requireUser(), String(cardId), String(draftId), String(version));
}

// Put a draft's conversation on a card, where it stays once it's sent.
export async function attachDraft(cardId: string, threadId: string): Promise<{ card?: BoardEmail; error?: string }> {
  const user = await requireUser();
  try {
    const [thread] = await summarizeThreads(user, [String(threadId)]);
    if (!thread) return { error: "That draft isn't in Gmail any more." };
    return await addThreadToCard(String(cardId), thread);
  } catch (e) {
    console.error("attachDraft failed", e);
    return { error: mailErrorMessage(e) };
  }
}

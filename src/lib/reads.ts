import type * as Actions from "@/app/actions";
import type * as Drafts from "@/app/drafts";
import type { ReadName } from "./readNames";

// The read-only server functions, the same to call as importing them from
// "@/app/actions", but fetched from /api/read so they don't hold up saves.
type Fns = typeof Actions & typeof Drafts;
const read = <K extends ReadName>(fn: K) =>
  (async (...args: unknown[]) => {
    const res = await fetch("/api/read", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fn, args }),
    });
    if (!res.ok) throw new Error(`Couldn't load ${fn} (${res.status})`);
    return res.json();
  }) as unknown as Fns[K];

export const fetchLabelEmails = read("fetchLabelEmails");
export const fetchInboxTriage = read("fetchInboxTriage");
export const fetchMoreTriage = read("fetchMoreTriage");
export const fetchEmailsBetween = read("fetchEmailsBetween");
export const fetchSentStarted = read("fetchSentStarted");
export const refreshEmails = read("refreshEmails");
export const searchMail = read("searchMail");
export const searchEverything = read("searchEverything");
export const fetchLabels = read("fetchLabels");
export const fetchThread = read("fetchThread");
export const fetchChats = read("fetchChats");
export const fetchChatMessages = read("fetchChatMessages");
export const fetchCalendarEntries = read("fetchCalendarEntries");
export const fetchTodayEvents = read("fetchTodayEvents");
export const fetchOffBoardTaskCards = read("fetchOffBoardTaskCards");
export const findEvents = read("findEvents");
export const fetchFiled = read("fetchFiled");
export const fetchPins = read("fetchPins");
export const fetchWaiting = read("fetchWaiting");
export const fetchRecentlyOpened = read("fetchRecentlyOpened");
export const fetchWaitingNames = read("fetchWaitingNames");
export const suggestLabels = read("suggestLabels");
export const fetchRecentlyArchived = read("fetchRecentlyArchived");
export const fetchDrafts = read("fetchDrafts");
export const fetchLooseDrafts = read("fetchLooseDrafts");
export const openDraft = read("openDraft");

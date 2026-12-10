import type * as Actions from "@/app/actions";
import type { ReadName } from "./readNames";

// The read-only server functions, the same to call as importing them from
// "@/app/actions", but fetched from /api/read so they don't hold up saves.
const read = <K extends ReadName>(fn: K) =>
  (async (...args: unknown[]) => {
    const res = await fetch("/api/read", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fn, args }),
    });
    if (!res.ok) throw new Error(`Couldn't load ${fn} (${res.status})`);
    return res.json();
  }) as unknown as (typeof Actions)[K];

export const fetchLabelEmails = read("fetchLabelEmails");
export const fetchLabelTriage = read("fetchLabelTriage");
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
export const labelsBySender = read("labelsBySender");
export const fetchRecentlyArchived = read("fetchRecentlyArchived");

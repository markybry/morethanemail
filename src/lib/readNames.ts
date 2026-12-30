// Server functions that only read (Gmail lists and searches, the board's checks
// for replies, Today). They're called through /api/read rather than as server
// actions: Next.js sends server actions one at a time, so a slow Gmail read
// would hold up a save behind it (a card dropped in a list, or linked into
// another, gone from view while its save waits, and lost if the page is left).
export const READ_NAMES = [
  "fetchLabelEmails",
  "fetchInboxTriage",
  "fetchMoreTriage",
  "fetchEmailsBetween",
  "fetchSentStarted",
  "refreshEmails",
  "searchMail",
  "searchEverything",
  "fetchLabels",
  "fetchThread",
  "fetchChats",
  "fetchChatMessages",
  "fetchCalendarEntries",
  "fetchTodayEvents",
  "fetchOffBoardTaskCards",
  "findEvents",
  "fetchFiled",
  "fetchPins",
  "fetchWaiting",
  "fetchRecentlyOpened",
  "fetchWaitingNames",
  "suggestLabels",
  "fetchRecentlyArchived",
  "fetchDrafts",
  "fetchLooseDrafts",
  "openDraft",
] as const;

export type ReadName = (typeof READ_NAMES)[number];

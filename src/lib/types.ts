// Plain, serializable shapes passed from server to client components.

export type TaskDTO = { id: string; title: string; notes: string; done: boolean; dueDate: string | null; dueTime: boolean; owner: string }; // owner: "me", a name, "agent", or ""
export type NoteDTO = { id: string; body: string; createdAt: string; superseded?: boolean }; // superseded: out of date, shown greyed out
export type LinkDTO = { id: string; url: string; title: string };
// A Google Calendar event, as listed for picking.
export type CalendarEvent = {
  eventId: string;
  title: string;
  start: string; // ISO; an all-day event's day at midnight UTC
  end: string;
  allDay: boolean;
  htmlLink: string;
  attendees: string[]; // lower-case addresses
  cancelled: boolean;
  location?: string;
};
// A calendar event linked to a card.
// Instant messages (WhatsApp), imported into chats and split out onto cards.
export type ChatMessageDTO = { id: string; chatId: string; chat: string; sender: string; sentAt: string; text: string; cardId: string | null; cardTitle: string | null; sorted: boolean };
export type ChatDTO = { id: string; name: string; labelIds: string[]; total: number; toSort: number; last: { sender: string; text: string; sentAt: string } | null };

// The calendar's own entries on cards (kept in the app), and linked meetings, with their card.
// who: the card's sender ("" for a ticket). detail: for a done entry, what was done (the card's summary or ticked tasks).
export type CalendarEntryDTO = {
  id: string;
  kind: "dated" | "done";
  title: string;
  start: string;
  cardId: string;
  cardTitle: string;
  labelIds: string[];
  who: string;
  detail: string;
};
export type CalendarMeetingDTO = { id: string; title: string; start: string; end: string; allDay: boolean; htmlLink: string; cardId: string; cardTitle: string };
export type EventDTO = { id: string; eventId: string; title: string; start: string; end: string; allDay: boolean; htmlLink: string; cancelled: boolean };
// Something the user did to a card, newest first. kind: moved | ticket | task | taskDone | thread (notes come from notes).
export type ActivityDTO = { kind: string; detail: string; at: string; actor?: string }; // actor: the agent, for a change made through MCP

// Enough about a thread to show it and to create its Email record.
// labelIds, when known, is saved so label views can filter without asking Gmail.
export type ThreadSnapshot = { threadId: string; subject: string; from: string; snippet: string; date: string; labelIds?: string[] };

// What's going on with a card, beyond its list: read first by people and agents.
// "Where it's at" is the card's summary.
export type Brief = {
  waitingOn: string; // who the ball is with ("me", a person, an organisation); "" for no one
  waitingSince: string | null; // ISO date
  waitingUntil: string | null; // till when (an appointment, a deadline), ISO date
  chasedAt: string | null; // the day they were last chased, ISO date
  chaseAt: string | null; // the day to ask again (see lib/chase), ISO date
  decisions: string[]; // decided already: not to be reopened
  watch: string[]; // tone, sensitivities, things not to do
  files: { label: string; location: string }[];
  updatedAt: string | null;
  updatedBy: string;
};

// One email thread on a card, as last seen.
export type CardThread = {
  threadId: string;
  subject: string;
  from: string;
  snippet: string;
  date: string;
  newReply: boolean;
  labelIds: string[];
};

// A card as the board shows it. The top-level thread fields are the card's
// first thread (the one it started from). `threads` is every thread on the
// card, newest first, that first one included.
export type BoardEmail = ThreadSnapshot & {
  unread: boolean;
  labelIds: string[];
  notes: NoteDTO[];
  tasks: TaskDTO[];
  links: LinkDTO[];
  events: EventDTO[]; // linked calendar events, soonest first
  messages: ChatMessageDTO[]; // instant messages split out onto the card, oldest first
  newReply: boolean; // has messages newer than the user last opened
  local: boolean; // a ticket with no email: subject is its title, snippet its description
  homeId: string | null; // the workflow it sits in a status of, if any (a card has one home)
  number: number | null; // the card's number (#42), to refer to it by: it never changes. Null until it's on the board
  title: string; // the card's title: its own, or the first thread's subject
  summary: string; // the brief's "where it's at": the situation now
  brief: Brief; // the rest of the brief, shown at the top of the card
  threads: CardThread[];
  tickets: { threadId: string; title: string; text: string }[]; // cards with no email linked into this one
  partOf: string | null; // for a thread added to another card: that card's threadId
  done: boolean; // in a finished status: off the board, in Inbox
  doneLaneId: string | null; // that finished status
  hidden: boolean; // filed (in Inbox) until a newer message arrives
  seenAt: string | null; // seen up to then (opened, or put in a status)
  fresh: boolean; // tracked from the Inbox, not opened or moved since: marked New, at the top of its list
  activity: ActivityDTO[]; // the card's latest few changes, newest first
};

// What linking one card into another moved, so it can be taken apart again.
export type LinkUndo = {
  card: string; // threadIds of the two cards
  child: string;
  threads: string[]; // ids of what went across
  notes: string[];
  tasks: string[];
  links: string[];
  events: string[];
  activity: string[];
  sharedEvents: string[]; // events both had: the card's was kept
  made: string[]; // notes written to keep the linked card's own words
  labels: string[]; // labels its email gained
  cardLabels?: string[]; // labels the card's email gained from a ticket dropped onto it
  cardLeftInbox?: boolean; // and it came out of the Inbox with them
  placement: { workspaceId: string; laneId: string; position: number; movedAt: string; archivedAt: string | null } | null;
  gavePlacement: boolean; // the card had no status and took the linked one's
};

// reopenOnReply: a new reply sends the email back to unsorted for triage.
// finished: work here is done; its cards don't count as open, moving a card
// here takes it off the board into Inbox (Gmail is left alone).
// since: when each card came into this status (ISO), by threadId.
export type LaneDTO = {
  id: string;
  name: string;
  reopenOnReply: boolean;
  finished: boolean;
  threadIds: string[];
  since: Record<string, string>;
  labelId: string | null; // the label whose board added it (null: on All, so everywhere)
  parentId: string | null; // the status it sits in, on the boards above that label
  role: LaneRole | null; // a system status: cards move into it by themselves; never deleted
};
export type LaneRole = "waiting" | "blocked" | "done";

// What one label's board changes about the statuses it inherits (see lib/lanes).
export type LaneCustom = { names: Record<string, string>; hidden: Record<string, boolean>; order: string[] };

export type TemplateLane = { name: string; reopenOnReply: boolean; finished?: boolean };
export type LaneTemplateDTO = { id: string; name: string; builtIn: boolean; lanes: TemplateLane[] };

// ticketIds: tickets with no email that aren't in a lane (they join the unsorted column).
// lens: the label this workflow is being looked at through, if any. Only that
// label's cards show, and its Gmail emails fill the first column.
export type Lens = { labelId: string; name: string };
// chain: the lens's parent labels from the top, then itself (empty for All); custom: what each of those changes.
export type WorkspaceDTO = { id: string; labelId: string; name: string; lanes: LaneDTO[]; ticketIds: string[]; lens: Lens | null; chain: Lens[]; custom: Record<string, LaneCustom> };

// A card in the Inbox view. at: when it reached its finished status, or was filed.
export type FiledCard = { card: BoardEmail; at: string; laneId?: string; status?: string };

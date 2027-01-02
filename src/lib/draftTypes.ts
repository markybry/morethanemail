// What the drafts on a card look like to the page. No server code here.

export type SendAs = { address: string; name: string; isDefault: boolean; signature?: string }; // signature: the HTML set for it in Gmail

// One in the card's list.
export type DraftSummary = { id: string; threadId: string; messageId: string; from: string; to: string; subject: string; snippet: string; date: string; isNew: boolean }; // isNew: not a reply to anything

// One open for editing. `own` is the user's own words; the quoted text is shown, never changed.
export type DraftDetail = {
  id: string;
  threadId: string;
  version: string; // changes with anything in the draft: a save or send says which one it was made from
  from: string; // the address on the draft, "" for none
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  isNew: boolean;
  format: "html" | "text" | "locked"; // locked: laid out in a way only Gmail can edit
  own: string;
  quoted: string;
  files: { name: string; size: number }[];
  sendFrom: string[]; // where the card's mail goes from, by its labels or else by what was sent before: none means the draft's own address, several means the user picks
  addresses: SendAs[]; // what Gmail lets them send from
};

export type DraftInput = {
  cardId: string;
  draftId: string;
  version: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  own?: string; // left out: the text wasn't touched
  from: string; // "" (saving only): not picked yet, so left as it is
  fromChosen?: boolean; // the user picked it, rather than it being filled in
};

// changed / gone: the draft isn't as it was opened, so nothing was saved, sent or deleted.
export type DraftProblem = { error: string; changed?: boolean; gone?: boolean };
export type DraftSent = { sent: true; from: string; threadId: string; note?: string }; // note: something to check

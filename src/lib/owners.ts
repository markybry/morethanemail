// Task owners: who does a task. Free text, with a few meanings of its own:
// "me" (the user), "agent" (an AI agent), anyone else by name. No server code
// here, so it can be tested on its own and used in the browser.

export const ME = "me";
export const AGENT = "agent";

const clean = (s: string) => s.trim().replace(/\s+/g, " ").slice(0, 80);

// As stored: "Me" and "ME" are "me", "Agent" is "agent", names keep their case.
export function normaliseOwner(owner: string): string {
  const v = clean(owner);
  const lower = v.toLowerCase();
  return lower === ME || lower === AGENT ? lower : v;
}

// The user themselves: "me", or their own name.
export const isMine = (owner: string, myName?: string | null) => {
  const o = normaliseOwner(owner).toLowerCase();
  return o === ME || (!!myName && o === myName.trim().toLowerCase());
};

// How it reads on screen.
export const ownerLabel = (owner: string) => (owner === ME ? "Me" : owner === AGENT ? "Agent" : owner);

// Words that start a task and are followed by "to" without being anyone:
// "Need to call", "Reply to Sini", "Go to the bank".
const NOT_NAMES = new Set(
  "need needs have has had want wants try tries remember going got plan plans due reply replies write talk speak send go get move add back up ready able link respond return report forward next email call text ring chase look listen point note way time hard easy nice good best what how who when where why this that these those it they we you i he she and or then also still just please must should could would will can may might ask tell remind check confirm agree decide sign pay book arrange".split(
    " ",
  ),
);

// "Sini to send the quote" → "Sini"; "JR to sign" → "JR"; "Mary Ann to call" →
// "Mary Ann". Only a suggestion: it's offered for the user to accept.
export function suggestOwner(title: string): string | null {
  const m = title.trim().match(/^((?:[A-Z][\p{L}'’.-]*)(?:\s+[A-Z][\p{L}'’.-]*){0,2})\s+to\s+\S/u);
  if (!m) return null;
  const name = m[1];
  if (name.split(/\s+/).some((w) => NOT_NAMES.has(w.toLowerCase()))) return null;
  return name;
}

// Owner filters for listing work: "me" (the user's), "others" (set, and not the
// user's or an agent's), or a name (case ignored).
export function ownerMatches(filter: string, owner: string, myName?: string | null): boolean {
  const f = filter.trim().toLowerCase();
  if (!owner) return false;
  if (f === ME || f === "mine") return isMine(owner, myName);
  if (f === "others") return !isMine(owner, myName) && normaliseOwner(owner) !== AGENT;
  return normaliseOwner(owner).toLowerCase() === normaliseOwner(filter).toLowerCase();
}

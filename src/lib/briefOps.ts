// Changing the card brief's lists (decisions, watch, files) a piece at a time:
// replace the whole list, add to it, or take items off. No server code here, so
// it can be tested on its own.

export type BriefFile = { label: string; location: string };

// One list change. `set` replaces the list first; then `add` appends what isn't
// there yet; then `remove` takes off matching items (case and spacing ignored).
export type ListChange<T> = { set?: T[]; add?: T[]; remove?: string[] };

// The most a brief holds. Over it is refused, never cut: a decision cut mid-word
// can lose the part that mattered.
export const BRIEF_MAX = { where: 5000, waitingOn: 200, item: 1000, location: 1000, items: 50 } as const;
export function fits(what: string, text: string, max: number): string {
  if (text.length > max) throw new Error(`${what} is ${text.length} characters, over the limit of ${max}. Nothing was saved: shorten it, or put the detail in a note. It starts "${text.slice(0, 60)}…"`);
  return text;
}
// Refuses a change that wouldn't save, before it's proposed.
export function checkBrief(c: { where_its_at?: string; waiting_on?: string; decisions?: ListChange<string>; watch?: ListChange<string>; files?: ListChange<BriefFile> }): string | null {
  try {
    fits("Where it's at", c.where_its_at ?? "", BRIEF_MAX.where);
    fits("Who it's waiting on", (c.waiting_on ?? "").trim(), BRIEF_MAX.waitingOn);
    changeTextList([], c.decisions);
    changeTextList([], c.watch);
    changeFileList([], c.files);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}
const fitsItems = <T,>(list: T[]): T[] => {
  if (list.length > BRIEF_MAX.items) throw new Error(`That would make ${list.length} items, over the limit of ${BRIEF_MAX.items}. Nothing was saved: take some off first.`);
  return list;
};

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
// The same words, whatever their case and spacing.
export const sameText = (a: string, b: string) => !!norm(a) && norm(a) === norm(b);
const clip = (s: string) => fits("That item", s.trim().replace(/\s+/g, " "), BRIEF_MAX.item);

export function changeTextList(current: string[], change: ListChange<string> | undefined): string[] {
  if (!change) return current;
  let list = change.set ? change.set.map(clip).filter(Boolean) : [...current];
  for (const item of (change.add ?? []).map(clip).filter(Boolean)) if (!list.some((x) => norm(x) === norm(item))) list.push(item);
  const gone = new Set((change.remove ?? []).map(norm));
  list = list.filter((x) => !gone.has(norm(x)));
  return fitsItems(dedupe(list, norm));
}

// A file is matched for removal by its label or its location.
export function changeFileList(current: BriefFile[], change: ListChange<BriefFile> | undefined): BriefFile[] {
  if (!change) return current;
  const clean = (f: BriefFile): BriefFile => ({ label: clip(f.label ?? ""), location: fits("That location", (f.location ?? "").trim(), BRIEF_MAX.location) });
  const key = (f: BriefFile) => norm(f.location || f.label);
  let list = change.set ? change.set.map(clean).filter((f) => f.label || f.location) : [...current];
  for (const f of (change.add ?? []).map(clean).filter((f) => f.label || f.location)) {
    const at = list.findIndex((x) => key(x) === key(f));
    if (at >= 0) list[at] = f; // the same place again: its new label
    else list.push(f);
  }
  const gone = new Set((change.remove ?? []).map(norm));
  list = list.filter((f) => !gone.has(norm(f.label)) && !gone.has(norm(f.location)));
  return fitsItems(dedupe(list, key));
}

// Stored files, read safely: anything that isn't { label, location } is dropped.
export function readFiles(json: unknown): BriefFile[] {
  if (!Array.isArray(json)) return [];
  return json.flatMap((f) =>
    f && typeof f === "object" && (typeof f.label === "string" || typeof f.location === "string")
      ? [{ label: typeof f.label === "string" ? f.label : "", location: typeof f.location === "string" ? f.location : "" }]
      : [],
  );
}

function dedupe<T>(list: T[], key: (x: T) => string): T[] {
  const seen = new Set<string>();
  return list.filter((x) => {
    const k = key(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// Days since the brief last changed; null if it never has.
export const briefAgeDays = (updatedAt: string | null, now = Date.now()): number | null =>
  updatedAt ? Math.floor((now - new Date(updatedAt).getTime()) / 86_400_000) : null;

// A brief that hasn't been touched in this long, on a card still being worked on, says so.
export const BRIEF_STALE_DAYS = 14;

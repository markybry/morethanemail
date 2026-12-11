// Changing the card brief's lists (decisions, watch, files) a piece at a time:
// replace the whole list, add to it, or take items off. No server code here, so
// it can be tested on its own.

export type BriefFile = { label: string; location: string };

// One list change. `set` replaces the list first; then `add` appends what isn't
// there yet; then `remove` takes off matching items (case and spacing ignored).
export type ListChange<T> = { set?: T[]; add?: T[]; remove?: string[] };

const MAX_ITEMS = 50;
const MAX_TEXT = 300;

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const clip = (s: string) => s.trim().replace(/\s+/g, " ").slice(0, MAX_TEXT);

export function changeTextList(current: string[], change: ListChange<string> | undefined): string[] {
  if (!change) return current;
  let list = change.set ? change.set.map(clip).filter(Boolean) : [...current];
  for (const item of (change.add ?? []).map(clip).filter(Boolean)) if (!list.some((x) => norm(x) === norm(item))) list.push(item);
  const gone = new Set((change.remove ?? []).map(norm));
  list = list.filter((x) => !gone.has(norm(x)));
  return dedupe(list, norm).slice(0, MAX_ITEMS);
}

// A file is matched for removal by its label or its location.
export function changeFileList(current: BriefFile[], change: ListChange<BriefFile> | undefined): BriefFile[] {
  if (!change) return current;
  const clean = (f: BriefFile): BriefFile => ({ label: clip(f.label ?? ""), location: (f.location ?? "").trim().slice(0, 1000) });
  const key = (f: BriefFile) => norm(f.location || f.label);
  let list = change.set ? change.set.map(clean).filter((f) => f.label || f.location) : [...current];
  for (const f of (change.add ?? []).map(clean).filter((f) => f.label || f.location)) {
    const at = list.findIndex((x) => key(x) === key(f));
    if (at >= 0) list[at] = f; // the same place again: its new label
    else list.push(f);
  }
  const gone = new Set((change.remove ?? []).map(norm));
  list = list.filter((f) => !gone.has(norm(f.label)) && !gone.has(norm(f.location)));
  return dedupe(list, key).slice(0, MAX_ITEMS);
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

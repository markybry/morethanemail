// Statuses flow down the labels: All's go to every label, a label's to its
// sub-labels. A label can rename, hide or reorder what it inherits and add its
// own; whatever it hasn't changed keeps following the board above.
import type { LaneCustom, LaneDTO } from "./types";

export const EMPTY_CUSTOM: LaneCustom = { names: {}, hidden: {}, order: [] };
export const isEmptyCustom = (c: LaneCustom | undefined) =>
  !c || (Object.keys(c.names).length === 0 && Object.keys(c.hidden).length === 0 && c.order.length === 0);

export type BoardLane = LaneDTO & {
  hidden: boolean;
  inheritedName: string; // what the board above calls it
};

// An order that may be out of date: what it doesn't know stays after whatever it
// followed, so a status added above turns up in its place.
function applyOrder(ids: string[], order: string[]): string[] {
  if (!order.length) return ids;
  const out = order.filter((id) => ids.includes(id));
  ids.forEach((id, i) => {
    if (out.includes(id)) return;
    let at = 0;
    for (let k = i - 1; k >= 0; k--) {
      const p = out.indexOf(ids[k]);
      if (p >= 0) {
        at = p + 1;
        break;
      }
    }
    out.splice(at, 0, id);
  });
  return out;
}

// The statuses of one board, in order, hidden ones included (marked). chain is
// the label ids from the top-most parent down to the label being looked through;
// empty for All.
export function resolveLanes(lanes: LaneDTO[], chain: string[], custom: Record<string, LaneCustom>): BoardLane[] {
  const byId = new Map(lanes.map((l) => [l.id, l]));
  let ids = lanes.filter((l) => !l.labelId).map((l) => l.id);
  const names = new Map(lanes.map((l) => [l.id, l.name]));
  const hidden = new Map<string, boolean>();
  let above = new Map(names);
  for (const label of chain) {
    above = new Map(names);
    const added = new Map<string, number>(); // how many it added to each parent, so they keep their order
    for (const l of lanes) {
      if (l.labelId !== label) continue;
      const parent = l.parentId ?? "";
      const at = ids.indexOf(parent);
      const n = added.get(parent) ?? 0;
      added.set(parent, n + 1);
      ids = at < 0 ? [...ids, l.id] : [...ids.slice(0, at + 1 + n), l.id, ...ids.slice(at + 1 + n)];
    }
    const c = custom[label];
    if (!c) continue;
    for (const [id, name] of Object.entries(c.names)) names.set(id, name);
    for (const [id, h] of Object.entries(c.hidden)) hidden.set(id, h);
    ids = applyOrder(ids, c.order);
  }
  return ids.map((id) => ({
    ...byId.get(id)!,
    name: names.get(id)!,
    hidden: !byId.get(id)!.role && (hidden.get(id) ?? false), // a system status always shows
    inheritedName: above.get(id)!,
  }));
}

// Which column each status's cards show in: the top-level status it sits in. A
// status that sits in another is a section of that column (Waiting › Needs
// assessment), never a column of its own. One of All's that's hidden here still
// holds its own cards, so none drop out of sight.
export function columnMap(lanes: LaneDTO[]): Map<string, string> {
  const byId = new Map(lanes.map((l) => [l.id, l]));
  const find = (id: string, depth = 0): string => {
    const parent = byId.get(id)?.parentId;
    return parent && byId.has(parent) && depth < 20 ? find(parent, depth + 1) : id;
  };
  return new Map(lanes.map((l) => [l.id, find(l.id)]));
}

// The section of its column a status's cards show in: the status sitting
// straight in the column that it is (or is inside), when that's on show here;
// else the column itself ("Other").
export function sectionMap(lanes: LaneDTO[], board: BoardLane[], columns: Map<string, string>): Map<string, string> {
  const byId = new Map(lanes.map((l) => [l.id, l]));
  const here = new Map(board.map((l) => [l.id, l]));
  return new Map(
    lanes.map((l) => {
      const col = columns.get(l.id) ?? l.id;
      let cur: LaneDTO | undefined = l;
      for (let depth = 0; cur?.parentId && cur.parentId !== col && depth < 20; depth++) cur = byId.get(cur.parentId);
      const shown = cur && cur.id !== col && here.get(cur.id) && !here.get(cur.id)!.hidden;
      return [l.id, shown ? cur!.id : col];
    }),
  );
}

// A status and everything that sits in it, however deep.
export function withDescendants(lanes: { id: string; parentId: string | null }[], id: string): Set<string> {
  const out = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const l of lanes)
      if (l.parentId && out.has(l.parentId) && !out.has(l.id)) {
        out.add(l.id);
        grew = true;
      }
  }
  return out;
}

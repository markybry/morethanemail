import { byPressing, STATES, type CardState, type Placed } from "./cardState";
import { isMine } from "./owners";

// The board's columns can be the user's lists, or worked out from the cards:
// whose move it is, their labels, or who they're waiting on. No server code: it
// runs in the browser and in tests.
export type ColumnsBy = "next" | "list" | "label" | "person";
export const COLUMNS_BY: { id: ColumnsBy; name: string }[] = [
  { id: "next", name: "Next step" },
  { id: "list", name: "List" },
  { id: "label", name: "Label" },
  { id: "person", name: "Person" },
];

// labelPath: the label a card dropped there gets.
export type BoardColumn = { key: string; title: string; hint?: string; state?: CardState; labelPath?: string; cards: Placed[] };

// The label columns a card belongs in: the labels one level under the open one
// (top-level ones on All), each once. [""] for none.
export function labelColumns(names: string[], under: string | null): string[] {
  const inside = under ? names.filter((n) => n.startsWith(`${under}/`)) : names;
  const depth = under ? under.split("/").length + 1 : 1;
  const out = [...new Set(inside.map((n) => n.split("/").slice(0, depth).join("/")))].sort((a, b) => a.localeCompare(b));
  return out.length ? out : [""];
}

// Always there, so the board keeps its shape; New and Chase come and go.
const KEPT: CardState[] = ["mine", "theirs", "none", "later"];

export function columnsFrom(by: Exclude<ColumnsBy, "list">, cards: Placed[], o: { under: string | null; namesOf: (p: Placed) => string[]; myName: string | null }): BoardColumn[] {
  const placed = [...cards].sort(byPressing);
  if (by === "next")
    return STATES.map((s) => ({ key: s.id, title: s.name, hint: s.hint, state: s.id, cards: placed.filter((p) => p.state === s.id) })).filter(
      (c) => c.cards.length > 0 || KEPT.includes(c.state),
    );
  const out = new Map<string, BoardColumn>();
  const add = (key: string, p: Placed, make: () => Omit<BoardColumn, "key" | "cards">) => {
    if (!out.has(key)) out.set(key, { key, cards: [], ...make() });
    out.get(key)!.cards.push(p);
  };
  for (const p of placed) {
    if (by === "label")
      for (const path of labelColumns(o.namesOf(p), o.under))
        add(path, p, () => ({ title: path ? path.split("/").pop()! : o.under ? `Just ${o.under.split("/").pop()}` : "No label", labelPath: path || undefined }));
    else {
      const who = isMine(p.who, o.myName) ? "Me" : p.who || "Nobody yet";
      add(who.toLowerCase(), p, () => ({ title: who }));
    }
  }
  const all = [...out.values()];
  // Labels keep their place, to be found again. People: the user first, then the most pressing.
  if (by === "label") return all.sort((a, b) => Number(!a.key) - Number(!b.key) || a.key.localeCompare(b.key));
  return all.sort((a, b) => Number(b.key === "me") - Number(a.key === "me"));
}

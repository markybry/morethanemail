"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useMail } from "./MailContext";

export type PickedLabel = { id: string } | { name: string }; // an existing label, or a new one to make ("Clients/JR" nests it)

// The one way to choose a label, wherever one is asked for: always a search box,
// the labels to browse one level at a time (› steps in, ‹ steps back), and
// creating a new one, inside the level being browsed. Keys: ↑/↓ move, Enter
// picks, → steps in, ← (in an empty box) steps back.
export function LabelPicker({
  onPick,
  exclude = [],
  autoFocus = false,
  busy = false,
  collapsed = false,
  suggest = [],
  startLevel = "",
  placeholder = "Search, browse or create a label…",
}: {
  onPick: (label: PickedLabel) => void;
  exclude?: string[]; // labels already on it: not offered
  autoFocus?: boolean;
  busy?: boolean;
  collapsed?: boolean; // the list shows only while the box is in use (inside a card)
  suggest?: string[]; // labels offered first (the row a card was dropped on), before the recent ones
  startLevel?: string; // open at this level (a folder row it was dropped on)
  placeholder?: string;
}) {
  const { labels, colorOf, recentLabels } = useMail();
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState(startLevel); // the label being browsed: "" for the top
  const [active, setActive] = useState(0);
  const [focused, setFocused] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  const own = useMemo(() => labels.filter((l) => l.id.startsWith("Label_")), [labels]);
  const byName = useMemo(() => new Map(own.map((l) => [l.name, l])), [own]);
  const hasKids = (path: string) => own.some((l) => l.name.startsWith(`${path}/`));
  const clean = (s: string) =>
    s
      .replace(/\\/g, "/") // a backslash nests too
      .split("/")
      .map((p) => p.trim())
      .filter(Boolean)
      .join("/");
  const q = clean(query).toLowerCase();

  // What's listed: matches anywhere when searching (names that start with it
  // first), else this level's labels (folders that aren't labels themselves too).
  type Item = { kind: "label"; path: string; id?: string; tag?: string } | { kind: "create"; name: string };
  const items = useMemo<Item[]>(() => {
    if (q) {
      const hits = own
        .filter((l) => !exclude.includes(l.id) && l.name.toLowerCase().includes(q))
        .sort((a, b) => {
          const sa = a.name.toLowerCase().split("/").some((p) => p.startsWith(q)) ? 0 : 1;
          const sb = b.name.toLowerCase().split("/").some((p) => p.startsWith(q)) ? 0 : 1;
          return sa - sb || a.name.localeCompare(b.name);
        })
        .slice(0, 30)
        .map((l): Item => ({ kind: "label", path: l.name, id: l.id }));
      const name = level && !q.includes("/") ? `${level}/${clean(query)}` : clean(query);
      const exists = own.some((l) => l.name.toLowerCase() === name.toLowerCase());
      return exists ? hits : [...hits, { kind: "create", name }];
    }
    const kids = [
      ...new Set(own.filter((l) => (level ? l.name.startsWith(`${level}/`) : true)).map((l) => l.name.slice(level ? level.length + 1 : 0).split("/")[0])),
    ]
      .sort((a, b) => a.localeCompare(b))
      .map((seg) => (level ? `${level}/${seg}` : seg))
      .filter((path) => !exclude.includes(byName.get(path)?.id ?? ""))
      .map((path): Item => ({ kind: "label", path, id: byName.get(path)?.id }));
    // First the suggested labels (where it was dropped), then at the top level
    // the ones used lately: each one click away.
    const quick = (ids: string[], tag: string) =>
      ids
        .filter((id) => !exclude.includes(id))
        .map((id) => own.find((l) => l.id === id))
        .filter((l) => !!l)
        .map((l): Item => ({ kind: "label", path: l.name, id: l.id, tag }));
    const suggested = quick(suggest, "suggested");
    const recent = level ? [] : quick(recentLabels.filter((id) => !suggest.includes(id)), "recent").slice(0, 5);
    const top = [...suggested, ...recent];
    return [...top, ...kids.filter((k) => k.kind !== "label" || !top.some((r) => r.kind === "label" && r.id === k.id))];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, level, own, exclude, recentLabels, byName, suggest]);

  useEffect(() => setActive(0), [q, level]);
  // Keep the highlighted one in sight.
  useEffect(() => {
    box.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = (it: Item | undefined) => {
    if (!it || busy) return;
    if (it.kind === "create") return onPick({ name: it.name });
    if (it.id) return onPick({ id: it.id });
    setLevel(it.path); // a folder that isn't a label: open it
    setQuery("");
  };
  const stepIn = (path: string) => {
    setLevel(path);
    setQuery("");
  };
  const up = () => setLevel(level.includes("/") ? level.slice(0, level.lastIndexOf("/")) : "");

  const show = !collapsed || focused || !!query || !!level;

  return (
    <div
      ref={box}
      onFocus={() => setFocused(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setFocused(false)}
    >
      <input
        autoFocus={autoFocus}
        value={query}
        disabled={busy}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          const it = items[active];
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, items.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            choose(it);
          } else if (e.key === "ArrowRight" && !query && it?.kind === "label" && hasKids(it.path)) {
            e.preventDefault();
            stepIn(it.path);
          } else if ((e.key === "ArrowLeft" || e.key === "Backspace") && !query && level) {
            e.preventDefault();
            up();
          }
        }}
        placeholder={level ? `Search, or a new label in ${level.split("/").pop()}…` : placeholder}
        aria-label="Choose a label"
        className="field w-full rounded-xl px-2.5 py-1.5 text-sm"
      />
      {show && (
        <div className="mt-2">
          {level && !q && (
            <button onClick={up} className="btn mb-1.5 max-w-full" title="Back up a level (←)">
              <span className="glyph">‹</span>
              <span className="truncate">{level.split("/").join(" › ")}</span>
            </button>
          )}
          <ul className="max-h-72 space-y-1 overflow-y-auto">
            {items.map((it, i) =>
              it.kind === "create" ? (
                <li key="create">
                  <button
                    data-i={i}
                    disabled={busy}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => choose(it)}
                    className={`btn btn-add w-full justify-start truncate px-3 py-1.5 text-sm ${active === i ? "ring-2 ring-[var(--color-act-add)]" : ""}`}
                  >
                    + Create “{it.name.split("/").join(" › ")}”
                  </button>
                </li>
              ) : (
                <li key={`${it.tag ?? ""}:${it.path}`} className="flex items-center gap-1">
                  <button
                    data-i={i}
                    disabled={busy}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => choose(it)}
                    className={`list-row flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left text-sm text-bark disabled:opacity-50 ${
                      active === i ? "text-terracotta ring-2 ring-terracotta/60" : ""
                    } ${it.id ? "" : "italic"}`}
                    title={it.id ? `Label it ${it.path.split("/").join(" › ")}` : "A folder: open it"}
                  >
                    <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: it.id ? colorOf(it.id) : "transparent" }} />
                    <span className="truncate">{q || it.tag ? it.path.split("/").join(" › ") : it.path.split("/").pop()}</span>
                    {it.tag && <span className={`ml-auto shrink-0 text-[0.6875rem] ${it.tag === "suggested" ? "font-bold text-terracotta" : "text-muted"}`}>{it.tag}</span>}
                  </button>
                  {!q && !it.tag && hasKids(it.path) && (
                    <button onClick={() => stepIn(it.path)} className="btn btn-icon shrink-0" title={`Labels in ${it.path.split("/").pop()} (→)`} aria-label={`Labels in ${it.path}`}>
                      <span className="glyph">›</span>
                    </button>
                  )}
                </li>
              ),
            )}
            {items.length === 0 && <li className="px-1 text-sm text-muted">{own.length ? "Nothing here." : "No labels yet: type a name to create one."}</li>}
          </ul>
          {!q && (
            <p className="mt-1.5 px-1 text-[0.6875rem] text-muted">
              Type to search everywhere{level ? ` or make a label in ${level.split("/").pop()}` : ", or to create one (Clients/JR nests it)"}.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

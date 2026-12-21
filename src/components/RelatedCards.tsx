"use client";

import { useEffect, useState } from "react";
import { fetchRelated, relateCards, unrelateCards } from "@/app/relations";
import type { Related } from "@/lib/relations";
import { AddButton, Section } from "./ui";

// Cards that bear on this one but stay apart (linking would merge them). Asked
// for when the section is open; relate another by its number.
export function RelatedCards({ cardId, onOpen }: { cardId: string; onOpen?: (cardId: string) => void }) {
  return (
    <Section id="related" title="Related cards">
      <List cardId={cardId} onOpen={onOpen} />
    </Section>
  );
}

function List({ cardId, onOpen }: { cardId: string; onOpen?: (cardId: string) => void }) {
  const [rows, setRows] = useState<Related[] | null>(null);
  const [other, setOther] = useState("");
  const [how, setHow] = useState("");
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    let live = true;
    void fetchRelated(cardId).then((r) => live && setRows(r), () => live && setRows([]));
    return () => {
      live = false;
    };
  }, [cardId]);
  const done = (res: { related?: Related[]; error?: string }) => {
    if (res.error) return setError(res.error);
    setError("");
    if (res.related) setRows(res.related);
  };
  return (
    <div>
      {rows === null ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        rows.length > 0 && (
          <ul className="mb-2 space-y-1">
            {rows.map((r) => (
              <li key={r.id} className="group flex items-start gap-2 rounded-lg bg-row px-2.5 py-1.5 text-sm">
                <button onClick={() => onOpen?.(r.id)} className="min-w-0 flex-1 text-left" disabled={!onOpen}>
                  <span className="block truncate font-semibold text-walnut hover:text-terracotta">
                    {r.number !== null && <span className="mr-1 font-mono font-normal text-faint">#{r.number}</span>}
                    {r.title}
                    {r.list && <span className="ml-1.5 text-xs font-normal text-muted">· {r.list}</span>}
                  </span>
                  {(r.note || r.whereItsAt) && <span className="block truncate text-xs text-bark">{r.note || r.whereItsAt}</span>}
                </button>
                <button
                  onClick={() => void unrelateCards(cardId, r.id).then(done)}
                  className="btn btn-icon shrink-0 opacity-0 group-hover:opacity-100 max-md:opacity-100"
                  title="No longer related"
                  aria-label={`Unrelate ${r.title}`}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )
      )}
      {!adding ? (
        <AddButton label="Related card" onClick={() => setAdding(true)} title="Relate another card to this one by its number" />
      ) : (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!other.trim()) return;
          void relateCards(cardId, other, how).then((res) => {
            done(res);
            if (!res.error) {
              setOther("");
              setHow("");
              setAdding(false);
            }
          });
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            setAdding(false);
          }
        }}
        className="flex flex-wrap gap-1.5"
      >
        <input autoFocus value={other} onChange={(e) => setOther(e.target.value)} placeholder="Card #" className="field w-24 rounded-xl px-2.5 py-1 text-sm" aria-label="Number of the card to relate" />
        <input value={how} onChange={(e) => setHow(e.target.value)} placeholder="How they relate (optional)" className="field min-w-0 flex-1 rounded-xl px-2.5 py-1 text-sm" />
        <button disabled={!other.trim()} className="btn btn-add btn-icon" aria-label="Relate">
          +
        </button>
        <button type="button" onClick={() => setAdding(false)} className="btn">
          Cancel
        </button>
      </form>
      )}
      {error && <p className="mt-1 text-sm text-bad-ink">{error}</p>}
    </div>
  );
}

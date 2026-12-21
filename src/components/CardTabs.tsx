"use client";

import { LabelEdge } from "./LabelEdge";

export type CardTab = { id: string; title: string; number: number | null; labelIds: string[] };

// Tickets left open while you work on them, as tabs above the board: the board
// first, then each open card. Opening a card adds its tab; × closes it.
export function CardTabs({
  tabs,
  active,
  boardName,
  onBoard,
  onSelect,
  onClose,
}: {
  tabs: CardTab[];
  active: string | null; // the open card's id, or null when the board shows
  boardName: string;
  onBoard: () => void;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
}) {
  const shape = (on: boolean) =>
    `relative flex h-8 shrink-0 items-center overflow-hidden rounded-t-xl border border-b-0 text-sm transition-colors ${
      on ? "border-line-strong bg-paper font-semibold text-walnut" : "border-line bg-row text-bark hover:bg-oat"
    }`;
  return (
    <nav aria-label="Open cards" className="flex h-10 shrink-0 items-end gap-1 overflow-x-auto border-b border-line-strong bg-cream px-2 [scrollbar-width:none]">
      <button onClick={onBoard} className={`${shape(active === null)} px-3`} aria-current={active === null ? "page" : undefined} title="Back to the board (Esc)">
        <BoardIcon />
        <span className="ml-1.5 max-w-40 truncate">{boardName}</span>
      </button>
      {tabs.map((t) => (
        <div key={t.id} className={`${shape(active === t.id)} max-w-60 min-w-28`}>
          <LabelEdge labelIds={t.labelIds} className="w-1" />
          <button
            onClick={() => onSelect(t.id)}
            onAuxClick={(e) => e.button === 1 && onClose(t.id)} // middle click closes, as in a browser
            className="min-w-0 flex-1 truncate py-1 pr-1 pl-3 text-left"
            aria-current={active === t.id ? "page" : undefined}
            title={t.number !== null ? `#${t.number} ${t.title}` : t.title}
          >
            {t.number !== null && <span className="mr-1 font-mono text-xs font-normal text-muted">#{t.number}</span>}
            {t.title}
          </button>
          <button
            onClick={() => onClose(t.id)}
            className="btn btn-icon mr-1 h-5 w-5 shrink-0 justify-center p-0 text-xs"
            aria-label={`Close ${t.title}`}
            title="Close this card"
          >
            ×
          </button>
        </div>
      ))}
    </nav>
  );
}

// Three columns: the board.
function BoardIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden className="shrink-0">
      <rect x="1.5" y="2.5" width="3.5" height="11" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="6.25" y="2.5" width="3.5" height="7" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="11" y="2.5" width="3.5" height="9" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

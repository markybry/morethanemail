"use client";

import { useEffect, useRef, useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { AllDot } from "./AllDot";
import { LabelDot } from "./LabelDot";
import { LabelEdge } from "./LabelEdge";

// An open card, or an open label's board (its id is labelTab(labelId)).
export type CardTab = { id: string; title: string; number: number | null; labelIds: string[]; fresh: boolean; label?: { path: string; color?: string } };

const LABEL = "label:";
export const ALL = "INBOX"; // the board of everything, by its label id
export const TAB_DROP = "tabdrop:"; // a label's tab, as somewhere to drop a card (then its label id)
export const labelTab = (labelId: string) => LABEL + labelId;
export const tabLabelId = (id: string) => (id.startsWith(LABEL) ? id.slice(LABEL.length) : null);

// The tabs as last shown, kept while moving between boards (each board is built
// afresh), so the strip stays put instead of emptying and filling again.
export const keptTabs: { ids: string[]; shown: CardTab[] } = { ids: [], shown: [] };

type Props = {
  tabs: CardTab[];
  active: string; // the tab showing
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onMove: (id: string, before: string | null) => void; // dragged to sit before another tab (null: at the end)
};

// Labels and tickets left open while you work on them, as tabs above the board:
// each one opened (All among them). Opening a label or a card adds its tab; ×
// closes it; drag to reorder. On a phone, where a row of tabs takes too much room, a picker.
export function CardTabs(p: Props) {
  return (
    <>
      <Strip {...p} />
      <Picker {...p} />
    </>
  );
}

function Strip({ tabs, active, onSelect, onClose, onMove }: Props) {
  const strip = useRef<HTMLElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  // The showing tab in sight, however many are open.
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, tabs.length]);
  // The showing tab is one with what's under it: its colour (the card's header,
  // or the board), and no line between them.
  const shape = (on: boolean, board: boolean) =>
    `relative flex shrink-0 items-center overflow-hidden rounded-t-xl border border-b-0 text-sm transition-colors ${
      on
        ? `h-9 border-line-strong font-semibold shadow-[inset_0_3px_0_var(--color-terracotta)] ${board ? "tab-board" : "bg-cream text-walnut"}`
        : "mb-px h-7 border-line bg-row text-muted hover:text-ink"
    }`;
  return (
    <nav ref={strip} aria-label="Open tabs" className="flex h-10 shrink-0 items-end gap-1 overflow-x-auto bg-oat px-2 shadow-[inset_0_-1px_0_var(--color-line-strong)] [scrollbar-width:none] max-md:hidden">
      {tabs.map((t) => (
        <Droppable key={t.id} labelId={t.label ? tabLabelId(t.id) : null}>
          {(drop, over_) => (
        <div
          ref={drop}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", t.id);
            setDragging(t.id);
          }}
          onDragOver={(e) => {
            if (!dragging || dragging === t.id) return;
            e.preventDefault();
            setOver(t.id);
          }}
          onDragLeave={() => setOver((o) => (o === t.id ? null : o))}
          onDrop={(e) => {
            e.preventDefault();
            if (dragging && dragging !== t.id) onMove(dragging, t.id);
            setDragging(null);
            setOver(null);
          }}
          onDragEnd={() => {
            setDragging(null);
            setOver(null);
          }}
          className={`${shape(active === t.id, !!t.label)} max-w-60 min-w-28 ${dragging === t.id ? "opacity-50" : ""} ${over === t.id ? "shadow-[inset_3px_0_0_var(--color-terracotta)]" : ""} ${over_ ? "ring-2 ring-terracotta ring-inset" : ""}`}
        >
          {!t.label && <LabelEdge labelIds={t.labelIds} className="w-1" />}
          <button
            onClick={() => onSelect(t.id)}
            onAuxClick={(e) => e.button === 1 && onClose(t.id)} // middle click closes, as in a browser
            className="flex min-w-0 flex-1 items-center gap-1 py-1 pr-1 pl-3 text-left"
            aria-current={active === t.id ? "page" : undefined}
            title={t.label ? t.label.path : `${t.number !== null ? `#${t.number} ` : ""}${t.title}${t.fresh ? " (new reply)" : ""}`}
          >
            {t.label &&
              (tabLabelId(t.id) === ALL ? <AllDot className="mr-0.5 h-3 w-3 shrink-0" /> : <LabelDot color={t.label.color} className="mr-0.5 h-2.5 w-2.5" />)}
            {t.fresh && <span className="h-2 w-2 shrink-0 rounded-full bg-terracotta" aria-label="New reply" />}
            {t.number !== null && <span className="shrink-0 font-mono text-xs font-normal text-muted">#{t.number}</span>}
            <span className="truncate">{t.title}</span>
          </button>
          <button
            onClick={() => onClose(t.id)}
            className="btn btn-icon mr-1 h-5 w-5 shrink-0 justify-center p-0 text-xs"
            aria-label={`Close ${t.title}`}
            title="Close this tab"
          >
            ×
          </button>
        </div>
          )}
        </Droppable>
      ))}
      {/* Dropped past the last tab: to the end. */}
      {dragging && (
        <div
          className="h-8 min-w-12 flex-1"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            onMove(dragging, null);
            setDragging(null);
            setOver(null);
          }}
        />
      )}
    </nav>
  );
}

// A label's tab takes a card dropped on it (All's doesn't: nothing to add).
function Droppable({ labelId, children }: { labelId: string | null; children: (ref: (el: HTMLElement | null) => void, over: boolean) => React.ReactNode }) {
  const off = !labelId || labelId === ALL;
  const { setNodeRef, isOver } = useDroppable({ id: `${TAB_DROP}${labelId ?? ""}`, disabled: off });
  return children(off ? () => {} : setNodeRef, !off && isOver);
}

// On a phone: a picker of the open tabs, and × for the one showing.
function Picker({ tabs, active, onSelect, onClose }: Props) {
  const current = tabs.find((t) => t.id === active);
  const fresh = tabs.filter((t) => t.fresh).length;
  return (
    <nav aria-label="Open tabs" className="flex shrink-0 items-center gap-1.5 border-b border-line-strong bg-cream px-2 py-1.5 md:hidden">
      <select
        value={current ? active : ""}
        onChange={(e) => e.target.value && onSelect(e.target.value)}
        className="field min-w-0 flex-1 rounded-xl px-2 py-1 text-sm"
        aria-label="Switch to an open tab"
      >
        <option value="">
          {tabs.length} open tab{tabs.length === 1 ? "" : "s"}
          {fresh ? ` · ${fresh} new` : ""}
        </option>
        {tabs.map((t) => (
          <option key={t.id} value={t.id}>
            {t.fresh ? "● " : ""}
            {t.number !== null ? `#${t.number} ` : ""}
            {t.title}
          </option>
        ))}
      </select>
      {current && (
        <button onClick={() => onClose(current.id)} className="btn btn-icon shrink-0" aria-label={`Close ${current.title}`} title="Close this tab">
          ×
        </button>
      )}
    </nav>
  );
}

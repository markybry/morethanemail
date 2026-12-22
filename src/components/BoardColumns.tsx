"use client";

import { useContext, useState } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import type { BoardEmail } from "@/lib/types";
import type { ChaseLog } from "@/lib/chaseSave";
import { COLUMNS_BY, type BoardColumn, type ColumnsBy } from "@/lib/boardColumns";
import { STATES, type CardState, type Placed } from "@/lib/cardState";
import { CardBoardContext, CardFace } from "./CardFace";
import { ChaseActions } from "./ChaseList";
import { LabelDot } from "./LabelDot";
import { COL_DONE, COL_LABEL, fitWidth, LANE_THEMES, T } from "./laneLook";
import { useMail } from "./MailContext";
import { NewCardForm } from "./NewCard";
import { ResizeHandle, widthVar, type useStoredWidth } from "./Resizable";
import { KebabMenu } from "./ui";
import { useExport } from "./useExport";

const TONE: Record<CardState, string> = {
  reply: "bg-info-bg text-info-ink",
  chase: "bg-bad-bg text-bad-ink",
  mine: "bg-ok-bg text-ok-ink",
  none: "bg-warn-bg text-warn-ink",
  theirs: "bg-oat text-bark",
  later: "bg-oat text-muted",
};
// Each next step keeps its colour, whichever others are showing.
const STATE_LOOK: Record<CardState, number> = { reply: 5, chase: 1, mine: 0, none: 2, theirs: 4, later: 5 };
const DONE_LOOK = 3;
const stateName = (s: CardState) => STATES.find((x) => x.id === s)!.name;
const pressed = (on: boolean) => `btn ${on ? "border-terracotta! bg-accent-soft! text-accent-ink!" : ""}`;

// What the columns are, and which cards are in them.
export function BoardCuts({
  by,
  onBy,
  only,
  onOnly,
  counts,
}: {
  by: ColumnsBy;
  onBy: (by: ColumnsBy) => void;
  only: CardState | null;
  onOnly: (s: CardState | null) => void;
  counts: Map<CardState, number>;
}) {
  const all = [...counts.values()].reduce((a, b) => a + b, 0);
  const states = STATES.filter((s) => counts.has(s.id));
  // By next step, every kind is a column already.
  const show = by !== "next" && all > 0;
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1.5 px-4 pt-3 max-md:hidden">
        <div role="group" aria-label="Columns by" className="flex items-center gap-1.5">
          <span className="text-xs font-semibold text-bark">Columns by</span>
          {COLUMNS_BY.map((c) => (
            <button key={c.id} onClick={() => onBy(c.id)} aria-pressed={by === c.id} className={pressed(by === c.id)}>
              {c.name}
            </button>
          ))}
        </div>
        {show && (
          <div role="group" aria-label="Show" className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-bark">Show</span>
            <button onClick={() => onOnly(null)} aria-pressed={!only} className={pressed(!only)}>
              All {all}
            </button>
            {states.map((s) => (
              <button key={s.id} onClick={() => onOnly(only === s.id ? null : s.id)} aria-pressed={only === s.id} title={s.hint} className={pressed(only === s.id)}>
                {s.name} {counts.get(s.id)}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2 border-b border-line bg-cream px-2 py-1.5 text-xs font-semibold text-bark md:hidden">
        <label className="flex min-w-0 flex-1 items-center gap-1.5">
          Columns
          <select value={by} onChange={(e) => onBy(e.target.value as ColumnsBy)} className="field min-w-0 flex-1 rounded-xl px-2 py-1 text-sm">
            {COLUMNS_BY.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        {show && (
          <label className="flex min-w-0 flex-1 items-center gap-1.5">
            Show
            <select value={only ?? ""} onChange={(e) => onOnly((e.target.value || null) as CardState | null)} className="field min-w-0 flex-1 rounded-xl px-2 py-1 text-sm">
              <option value="">All {all}</option>
              {states.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} {counts.get(s.id)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </>
  );
}

type Actions = { onOpen: (threadId: string) => void; onChase: (card: BoardEmail, log: ChaseLog) => void };

// The board with its columns worked out from the cards (lib/boardColumns), in
// place of the lists. A card can always be dragged to the sidebar or a tab;
// between columns only where that means something: onto a label, or Done.
export function BoardColumns({
  by,
  columns,
  done,
  width,
  takesLabel,
  takesDone,
  onNew,
  onFromWhatsApp,
  onArchive,
  ...act
}: Actions & {
  by: ColumnsBy;
  columns: BoardColumn[];
  done: BoardEmail[] | null; // finished cards, still to file; null to leave the column out
  width: ReturnType<typeof useStoredWidth>;
  takesLabel: (labelId: string) => boolean; // the dragged card would gain this label
  takesDone: boolean; // the dragged card isn't done yet
  onNew: (title: string) => Promise<void>;
  onFromWhatsApp: () => void;
  onArchive: (ids: string[]) => void;
}) {
  const { labels, colorOf } = useMail();
  const count = columns.length + (done ? 1 : 0);
  const size = width.width ? widthVar(width.width) : fitWidth(count);
  if (!count) return <p className="paper h-fit w-full rounded-2xl border border-line p-6 text-center text-bark max-md:w-[calc(100vw-1.5rem)]">No open cards here.</p>;
  return (
    <>
      {columns.map((c, i) => {
        const labelId = c.labelPath ? labels.find((l) => l.name === c.labelPath)?.id : undefined;
        return (
          <Column
            key={`${by}:${c.key}`}
            id={c.key}
            title={c.title}
            hint={c.hint}
            count={c.cards.length}
            look={c.state ? STATE_LOOK[c.state] : i}
            dot={labelId && colorOf(labelId)}
            size={size}
            width={width}
            dropId={labelId && `${COL_LABEL}${labelId}`}
            takes={!!labelId && takesLabel(labelId)}
            foot={c.state === "none" && <AddCard onNew={onNew} onFromWhatsApp={onFromWhatsApp} />}
          >
            {c.cards.map((p) => (
              <CardItem key={p.card.threadId} placed={p} column={c.key} showState={by !== "next"} {...act} />
            ))}
          </Column>
        );
      })}
      {done && (
        <Column
          id="done"
          title="Done"
          hint="Finished cards, still to export or archive"
          count={done.length}
          look={DONE_LOOK}
          size={size}
          width={width}
          dropId={COL_DONE}
          takes={takesDone}
          menu={
            done.length > 0 && (
              <KebabMenu
                label="Done: actions"
                items={[
                  {
                    label: `Archive all (${done.length})`,
                    run: () => onArchive(done.map((c) => c.threadId)),
                    tone: "file" as const,
                    confirm: `Archive ${done.length} card${done.length === 1 ? "" : "s"}?`,
                    hint: "Off the board. They're kept in Archive.",
                  },
                ]}
              />
            )
          }
        >
          {done.map((c) => (
            <DoneItem key={c.threadId} card={c} onOpen={act.onOpen} onArchive={() => onArchive([c.threadId])} />
          ))}
        </Column>
      )}
    </>
  );
}

function Column({
  id,
  title,
  hint,
  count,
  look,
  dot,
  size,
  width,
  dropId,
  takes,
  menu,
  foot,
  children,
}: {
  id: string;
  title: string;
  hint?: string;
  count: number;
  look: number;
  dot?: string;
  size: React.CSSProperties;
  width: ReturnType<typeof useStoredWidth>;
  dropId?: string;
  takes: boolean;
  menu?: React.ReactNode;
  foot?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: dropId ?? `none:${id}`, disabled: !dropId || !takes });
  const colors = LANE_THEMES[look % LANE_THEMES.length];
  return (
    <section
      ref={setNodeRef}
      id={`col-${id}`}
      data-column={id}
      aria-label={title}
      className={`lane animate-rise relative flex max-h-full shrink-0 snap-start flex-col rounded-3xl shadow-(--elev-sunken) ring-1 transition max-md:w-[calc(100vw-1.5rem)] md:w-[var(--w)] ${colors.box} ${
        takes ? (isOver ? "lane-over outline-3 outline-terracotta" : "outline-2 outline-terracotta/60 outline-dashed") : ""
      }`}
      style={size}
    >
      <div className={`mx-6 h-1.5 shrink-0 rounded-b-full ${colors.bar}`} />
      <ResizeHandle width={width.width} onResize={width.setWidth} onDone={width.save} onReset={width.reset} label="Resize columns" />
      <div className="flex items-center gap-2 px-3 pt-2.5 pb-1.5" title={hint}>
        {dot && <LabelDot color={dot} className="h-3 w-3 shrink-0" />}
        <h2 className={`min-w-0 truncate font-display text-base font-semibold ${colors.text}`}>{title}</h2>
        <span className={`rounded-full px-2 text-[0.6875rem] font-bold text-cream ${colors.count}`}>{count}</span>
        {menu && <div className="ml-auto">{menu}</div>}
      </div>
      <ul className="flex min-h-24 flex-1 flex-col gap-3 overflow-y-auto px-2.5 pt-0.5 pb-2.5">{children}</ul>
      {foot && <div className="px-2.5 pb-2.5">{foot}</div>}
    </section>
  );
}

function AddCard({ onNew, onFromWhatsApp }: { onNew: (title: string) => Promise<void>; onFromWhatsApp: () => void }) {
  const [adding, setAdding] = useState(false);
  if (adding) return <NewCardForm onCreate={onNew} onClose={() => setAdding(false)} />;
  return (
    <KebabMenu
      label="Add a card"
      glyph="add"
      round
      up
      items={[
        { label: "Card", run: () => setAdding(true), hint: "A new card with no email. It starts here until it has a next step" },
        { label: "From WhatsApp", run: onFromWhatsApp, hint: "Paste WhatsApp messages: they become a new card" },
      ]}
    />
  );
}

// The card as it is in the lists, to open or drag. A card with several labels
// is in several columns, so each copy has its own id.
function DragCard({ card, column, onOpen }: { card: BoardEmail; column: string; onOpen: (threadId: string) => void }) {
  const board = useContext(CardBoardContext);
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `${T}${card.threadId}@@${column}` });
  return (
    <div
      ref={setNodeRef}
      data-card={card.threadId}
      {...attributes}
      {...listeners}
      aria-label={`Open ${card.title}`}
      onClick={() => onOpen(card.threadId)}
      onDoubleClick={() => board?.gmail(card.threadId)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        onOpen(card.threadId);
      }}
      className={`touch-manipulation rounded-2xl ${isDragging ? "opacity-30" : ""}`}
    >
      <CardFace email={card} />
    </div>
  );
}

// An open card, with why it's here, and what can be done about it.
function CardItem({ placed: { card, state, why, who }, column, showState, onOpen, onChase }: Actions & { placed: Placed; column: string; showState: boolean }) {
  const board = useContext(CardBoardContext);
  return (
    <li>
      <DragCard card={card} column={column} onOpen={onOpen} />
      {(showState || why) && (
        <div className="mt-1 flex flex-wrap items-center gap-1.5 px-1 text-xs">
          {showState && <span className={`rounded-full px-2 py-0.5 font-semibold ${TONE[state]}`}>{stateName(state)}</span>}
          {why && <span className="text-bark">{why}</span>}
        </div>
      )}
      {state === "chase" && (
        <div className="px-1">
          <ChaseActions who={who} onChase={(log) => onChase(card, log)} />
        </div>
      )}
      {state === "none" && board && (
        <div className="mt-1.5 flex flex-wrap gap-1.5 px-1">
          <button onClick={() => onOpen(card.threadId)} className="btn btn-add" title="Open the card to add a task">
            + Task
          </button>
          <button onClick={() => board.askWaiting(card.threadId)} className="btn btn-add">
            + Waiting on…
          </button>
        </div>
      )}
    </li>
  );
}

// A finished card: exported to keep, then archived off the board.
function DoneItem({ card, onOpen, onArchive }: { card: BoardEmail; onOpen: (threadId: string) => void; onArchive: () => void }) {
  const exporter = useExport(card.threadId);
  return (
    <li>
      <DragCard card={card} column="done" onOpen={onOpen} />
      <div className="mt-1.5 flex flex-wrap gap-1.5 px-1">
        <button onClick={() => void exporter.run()} disabled={exporter.busy} className="btn" title="Download it as a PDF of everything on it, zipped with all its attachments">
          {exporter.busy ? "Preparing…" : "Export"}
        </button>
        <button onClick={onArchive} className="btn btn-file" title="Off the board, kept in Archive">
          Archive
        </button>
      </div>
      {exporter.error && <p className="mt-1 px-1 text-xs text-bad-ink">{exporter.error}</p>}
    </li>
  );
}

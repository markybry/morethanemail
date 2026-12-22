"use client";

import { useContext, useState } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import type { BoardEmail } from "@/lib/types";
import type { ChaseLog } from "@/lib/chaseSave";
import { COLUMNS_BY, type BoardColumn, type ColumnsBy } from "@/lib/boardColumns";
import { STATES, type CardState, type Placed } from "@/lib/cardState";
import { useStoredFlag } from "@/lib/stored";
import { CardBoardContext, CardFace } from "./CardFace";
import { ChaseActions } from "./ChaseList";
import { LabelDot } from "./LabelDot";
import { COL_DONE, COL_LABEL, LANE_THEMES, T } from "./laneLook";
import { useMail } from "./MailContext";
import { NewCardForm } from "./NewCard";
import { Chevron } from "./PanelToggle";
import { KebabMenu } from "./ui";
import { useExport } from "./useExport";

const TONE: Record<CardState, string> = {
  reply: "bg-info-bg text-info-ink",
  chase: "bg-bad-bg text-bad-ink",
  mine: "bg-accent-soft text-accent-ink",
  none: "bg-warn-bg text-warn-ink",
  theirs: "bg-oat text-bark",
  later: "bg-oat text-muted",
};
const ONE_WIDE = 4; // up to this many cards, a column is one card wide

type Look = { box: string; bar: string; text: string; count: string };
// Each next step keeps its colour, meaning the same in every theme (the lists'
// own colours don't: the fourth is red in some). Done is always green.
const STATE_LOOK: Record<CardState | "done", Look> = {
  reply: { box: "bg-info-bg ring-info-ink/25", bar: "bg-info-ink", text: "text-info-ink", count: "bg-info-ink text-info-bg" },
  chase: { box: "bg-bad-bg ring-bad-ink/25", bar: "bg-bad-ink", text: "text-bad-ink", count: "bg-bad-ink text-bad-bg" },
  mine: { box: "bg-accent-soft ring-accent-ink/25", bar: "bg-terracotta", text: "text-accent-ink", count: "bg-accent-ink text-accent-soft" },
  none: { box: "bg-warn-bg ring-warn-ink/25", bar: "bg-warn-ink", text: "text-warn-ink", count: "bg-warn-ink text-warn-bg" },
  theirs: { box: "bg-oat ring-line-strong", bar: "bg-bark", text: "text-bark", count: "bg-bark text-oat" },
  later: { box: "bg-oat/60 ring-line-strong", bar: "bg-faint", text: "text-muted", count: "bg-muted text-oat" },
  done: { box: "bg-ok-bg ring-ok-ink/25", bar: "bg-moss", text: "text-ok-ink", count: "bg-ok-ink text-ok-bg" },
};
const cycled = (i: number): Look => {
  const l = LANE_THEMES[i % LANE_THEMES.length];
  return { ...l, count: `${l.count} text-cream` };
};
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
  takesLabel: (labelId: string) => boolean; // the dragged card would gain this label
  takesDone: boolean; // the dragged card isn't done yet
  onNew: (title: string) => Promise<void>;
  onFromWhatsApp: () => void;
  onArchive: (ids: string[]) => void;
}) {
  const { labels, colorOf } = useMail();
  const count = columns.length + (done ? 1 : 0);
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
            look={c.state ? STATE_LOOK[c.state] : cycled(i)}
            fold={`${by}:${c.key}`}
            folded={c.state === "later"}
            keep={c.state === "mine"}
            dot={labelId && colorOf(labelId)}
            dropId={labelId && `${COL_LABEL}${labelId}`}
            takes={!!labelId && takesLabel(labelId)}
            foot={c.state === "mine" && <AddCard onNew={onNew} onFromWhatsApp={onFromWhatsApp} />}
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
          look={STATE_LOOK.done}
          fold="next:done"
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
  fold,
  folded = false,
  keep = false,
  dot,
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
  look: Look;
  fold: string; // where folding it is remembered
  folded?: boolean; // to start with
  keep?: boolean; // stays open with nothing in it (cards are added there)
  dot?: string;
  dropId?: string;
  takes: boolean;
  menu?: React.ReactNode;
  foot?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: dropId ?? `none:${id}`, disabled: !dropId || !takes });
  const [kept, toggleKept] = useStoredFlag(`mte.col.${fold}`, !folded);
  // With nothing in it, folded by itself (clicking it opens it for now).
  const [peek, setPeek] = useState(false);
  const empty = count === 0 && !keep;
  const open = empty ? peek : kept;
  const toggle = () => (empty ? setPeek(!peek) : toggleKept());
  const target = takes ? (isOver ? "lane-over outline-3 outline-terracotta" : "outline-2 outline-terracotta/60 outline-dashed") : "";
  // More than would fit down the screen: two cards wide, to see more at once.
  const wide = count > ONE_WIDE;
  // Folded: a slim strip with its name and count, still somewhere to drop.
  if (!open)
    return (
      <section ref={setNodeRef} id={`col-${id}`} data-column={id} aria-label={title} className={`lane relative flex w-12 shrink-0 snap-start flex-col rounded-3xl shadow-(--elev-sunken) ring-1 transition ${look.box} ${target}`}>
        <button onClick={toggle} aria-expanded={false} title={`Show ${title}${hint ? `. ${hint}` : ""}`} className={`flex min-h-0 flex-1 cursor-pointer flex-col items-center gap-2 rounded-3xl py-3 hover:bg-cream/40 ${look.text}`}>
          <Chevron open={false} />
          <span className={`rounded-full px-1.5 text-[0.6875rem] font-bold ${look.count}`}>{count}</span>
          <h2 className="min-h-0 truncate font-display text-base font-semibold [writing-mode:vertical-rl]">{title}</h2>
        </button>
      </section>
    );
  return (
    <section
      ref={setNodeRef}
      id={`col-${id}`}
      data-column={id}
      aria-label={title}
      className={`lane animate-rise relative flex max-h-full shrink-0 snap-start flex-col rounded-3xl shadow-(--elev-sunken) ring-1 transition max-md:w-[calc(100vw-1.5rem)] ${wide ? "md:grow-2 md:basis-[520px]" : "md:grow md:basis-[270px]"} ${look.box} ${target}`}
    >
      <div className={`mx-6 h-1.5 shrink-0 rounded-b-full ${look.bar}`} />
      <div className="flex items-center gap-2 px-3 pt-2.5 pb-1.5" title={hint}>
        <button onClick={toggle} aria-expanded aria-label={`Fold ${title}`} title="Fold this column" className={`-mx-1 shrink-0 cursor-pointer rounded-full p-1 hover:bg-cream/60 ${look.text}`}>
          <Chevron open />
        </button>
        {dot && <LabelDot color={dot} className="h-3 w-3 shrink-0" />}
        <h2 className={`min-w-0 truncate font-display text-base font-semibold ${look.text}`}>{title}</h2>
        <span className={`rounded-full px-2 text-[0.6875rem] font-bold ${look.count}`}>{count}</span>
        {menu && <div className="ml-auto">{menu}</div>}
      </div>
      {/* The open columns share the space there is; a wide one has its cards side by side. */}
      <ul className="grid min-h-24 flex-1 grid-cols-[repeat(auto-fill,minmax(min(100%,230px),1fr))] content-start items-start gap-3 overflow-y-auto px-2.5 pt-0.5 pb-2.5">{children}</ul>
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
        { label: "Card", run: () => setAdding(true), hint: "A new card with no email. What you type is its first task too" },
        { label: "From WhatsApp", run: onFromWhatsApp, hint: "Paste WhatsApp messages: they become a new card, to give a next step" },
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
    <li className="min-w-0">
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
    <li className="min-w-0">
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

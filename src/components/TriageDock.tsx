"use client";

import { useDroppable } from "@dnd-kit/core";
import { SortableContext, useSortable } from "@dnd-kit/sortable";
import type { BoardEmail } from "@/lib/types";
import { UNSORTED } from "./EmailPanel";
import { useStoredFlag } from "@/lib/stored";
import { useBottomOpen, useLeftOpen } from "@/lib/panels";
import { useEffect, useRef, useState } from "react";
import { Chevron, FoldHeader } from "./PanelToggle";
import { isPlainEmail, Row, type RowAction } from "./ListView";
import { heightVar, ResizeHandle, useStoredWidth } from "./Resizable";

// Droppable id of the dock; the board reads it as "lane:" + the unsorted column.
export const DOCK_ID = `lane:${UNSORTED}`;
const TRAY_KEY = "mte.trayOpen";
// The badge on mail from a sender chosen with "Always show sender".
export const ALWAYS_SHOWN = "★ Always shown";
// The badge on Updates/Promotions mail Gmail marked Important: noticed, but not yet wanted or not.
export const INTERESTING = "Interesting?";
// Rows stay where they are while one is dragged out (the list is by date).
const noShift = () => null;

// What a row still to triage can do, without opening it first.
export type Triage = {
  file: (threadId: string) => void; // asks for a label first when it has none
  trash: (threadId: string) => void; // to Gmail's Trash, with undo
};
// Rows with a tag (sent mail) only get Delete. Filing is a drag onto the sidebar,
// with a button only when that's out of sight (hidden, or on a phone).
function triageActions(t: Triage, e: BoardEmail, tag: string | undefined, sidebar: boolean) {
  const out: RowAction[] = [];
  if (!tag && !e.hidden) out.push({ label: "File", run: () => t.file(e.threadId), phoneOnly: sidebar, tone: "file" });
  if (!e.local) out.push({ label: "Delete", run: () => t.trash(e.threadId), tone: "danger" });
  return out;
}

// Under the lanes: the mail still to triage, dragged straight up into a status.
// The board only shows it when there is something in it. Folded (its chevron, or
// the top bar's toggle), it's just its header bar.
export function TriageDock({
  ids,
  trayIds,
  flagOf,
  emails,
  isInbox,
  hideLabelId,
  holding,
  source,
  triage,
  tagOf,
  cutoff,
  onOpen,
  onAllowSender,
  onIgnoreSender,
  onClearQueue,
  onShowOlder,
}: {
  ids: string[]; // not in a status, Done or filed
  trayIds: string[]; // the Inbox's Updates/Promotions/Social/Forums mail, folded away
  flagOf: (threadId: string) => string | undefined; // a badge for why a row is where it is ("Interesting?", "Known sender")
  emails: Record<string, BoardEmail>;
  isInbox: boolean;
  hideLabelId?: string;
  holding: boolean; // its last row is being dragged out
  // Seen through a label: triage shows that label's mail, or the whole Inbox.
  source?: { label: string; inbox: boolean; onToggle: () => void };
  triage: Triage;
  tagOf: (threadId: string) => string | undefined;
  cutoff: { from: string | null; applies: boolean };
  onOpen: (threadId: string) => void;
  onAllowSender: (threadId: string) => Promise<void>; // that sender skips the tray from now on
  onIgnoreSender: (threadId: string) => Promise<void>;
  onClearQueue: () => Promise<void>;
  onShowOlder: (on: boolean) => void;
}) {
  const [open, toggle] = useBottomOpen();
  const [sidebar] = useLeftOpen();
  const [trayOpen, toggleTray] = useStoredFlag(TRAY_KEY, false);
  // 0: as tall as its mail, up to 42%, until dragged to a height (desktop only).
  const height = useStoredWidth("mte.h.triage", 0, 96, 4000);
  const { setNodeRef, isOver } = useDroppable({ id: DOCK_ID });
  const trayUnread = trayIds.filter((id) => emails[id]?.unread).length;
  const senderActions = (id: string): RowAction[] => [
    { label: "Always show sender", run: () => void onAllowSender(id), tone: "add" },
    { label: "Ignore sender", run: () => void onIgnoreSender(id), tone: "warn" },
  ];
  const row = (id: string,i: number, tag: string | undefined, more: RowAction[] = [], flag?: string) => {
    const e = emails[id];
    if (!e) return null;
    return (
      <DraggableRow
        key={id}
        i={i}
        card={e}
        hideLabelId={hideLabelId}
        tag={tag}
        flag={flag}
        onOpen={onOpen}
        actions={[...triageActions(triage, e, tag, sidebar), ...more]}
      />
    );
  };
  return (
    <section
      ref={setNodeRef}
      id="col-inbox"
      aria-label="To triage"
      style={open && height.width ? heightVar(height.width) : undefined}
      className={`paper relative z-10 flex shrink-0 flex-col border-t-2 shadow-[0_-6px_16px_-10px_rgb(0_0_0/0.35)] transition-colors ${
        !open ? "" : height.width ? "max-h-[42%] md:h-[var(--h)] md:max-h-[calc(100%-6rem)]" : "max-h-[42%]"
      } ${isOver ? "border-terracotta" : "border-line-strong"}`}
    >
      {open && (
        <ResizeHandle
          edge="top"
          width={height.width}
          onResize={height.setWidth}
          onDone={height.save}
          onReset={height.reset}
          label="Resize triage"
        />
      )}
      {/* Folded, the dock is just this bar (mail can still be dropped on it). */}
      {(ids.length > 0 || trayIds.length > 0 || source) && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-1.5">
          <FoldHeader title={isInbox ? "Inbox to triage" : "To triage"} open={open} onToggle={toggle} hint={open ? "Fold triage down" : "Show triage"}>
            <span className="text-xs text-muted">
              {ids.length}
              {!open && trayIds.length > 0 && ` · ${trayIds.length} updates`}
            </span>
          </FoldHeader>
          {source && <SourceSwitch {...source} />}
          {open && <TriageFilter cutoff={cutoff} canClear={ids.length > 0} onShowOlder={onShowOlder} onClearQueue={onClearQueue} />}
          {open && (
            <span className="min-w-0 truncate text-xs text-muted max-md:hidden">
              Drag up into a status, hold over a card to link them{sidebar && ", or onto the sidebar to file"}
            </span>
          )}
        </div>
      )}
      {/* The last one being dragged out: the dock waits for the drop before it goes. */}
      {(open || !source) && ids.length === 0 && trayIds.length === 0 && (
        <p className="px-4 py-1.5 text-sm text-muted">
          {holding || !source ? "Drop here to leave it in triage." : source.inbox ? "Nothing in the Inbox to triage." : `Nothing in ${source.label} to triage.`}
        </p>
      )}
      <SortableContext items={[...ids, ...trayIds].map((t) => `t:${t}`)} strategy={noShift}>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {open && ids.length > 0 && (
            <ul className="space-y-1.5 px-4 pb-2 max-md:px-3">
              {/* Moved up from the tray only because Gmail marked it Important: the tray's sender buttons come with it,
                  until the sender is chosen (always shown: starred, buttons gone; ignored: gone). */}
              {ids.map((id, i) => row(id, i, tagOf(id), flagOf(id) === INTERESTING ? senderActions(id) : [], flagOf(id)))}
            </ul>
          )}
          {/* Gmail's Updates, Promotions, Social and Forums mail: skimmed here without burying real mail. */}
          {open && trayIds.length > 0 && (
            <div className={ids.length > 0 ?"border-t border-dashed border-line-strong" : ""}>
              <FoldHeader
                title="Updates & promotions"
                open={trayOpen}
                onToggle={toggleTray}
                hint="Mail Gmail sorted into Updates, Promotions, Social or Forums"
                className="px-4 py-1.5"
              >
                <span className="text-xs text-muted">
                  {trayIds.length}
                  {trayUnread > 0 && ` · ${trayUnread} unread`}
                </span>
              </FoldHeader>
              {trayOpen && (
                <p className="px-4 pb-1 text-xs text-muted">
                  Mail Gmail marks Important, mail from senders you know, starred mail and replies are already up with your main mail.
                </p>
              )}
              {trayOpen && (
                <ul className="space-y-1.5 px-4 pb-2 max-md:px-3">
                  {trayIds.map((id, i) =>
                    row(
                      id,
                      i,
                      undefined,
                      senderActions(id),
                      flagOf(id),
                    ),
                  )}
                </ul>
              )}
            </div>
          )}
        </div>
      </SortableContext>
    </section>
  );
}

// Which mail triage shows on a label's board: the label's own, or the whole Inbox
// (mail with no label yet, to drag onto a card here).
function SourceSwitch({ label, inbox, onToggle }: { label: string; inbox: boolean; onToggle: () => void }) {
  const choices = [
    { name: label, on: !inbox, hint: `Mail labelled ${label} that isn't on the board yet` },
    { name: "Inbox", on: inbox, hint: "Everything in the Inbox, labelled or not" },
  ];
  return (
    <div role="group" aria-label="Triage shows" className="inline-flex shrink-0 gap-0.5 rounded-full border border-line-strong bg-oat p-0.5">
      {choices.map((c) => (
        <button
          key={c.name}
          onClick={() => !c.on && onToggle()}
          aria-pressed={c.on}
          title={c.hint}
          className={`max-w-[10rem] truncate rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap transition ${
            c.on ? "bg-cream text-walnut shadow-sm ring-1 ring-line-strong" : "bg-row text-bark hover:text-terracotta"
          }`}
        >
          {c.name}
        </button>
      ))}
    </div>
  );
}

// What triage shows: all mail, or only what came after the queue was last
// cleared, and clearing it now. Next to the title, opening upward over the lanes.
function TriageFilter({
  cutoff,
  canClear,
  onShowOlder,
  onClearQueue,
}: {
  cutoff: { from: string | null; applies: boolean };
  canClear: boolean;
  onShowOlder: (on: boolean) => void;
  onClearQueue: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent | TouchEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", down);
    document.addEventListener("touchstart", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("touchstart", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const since = cutoff.from && new Date(cutoff.from).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const filtered = !!since && cutoff.applies;
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="What triage shows, and clearing the queue"
        className={`btn ${filtered ? "border-terracotta! bg-accent-soft! text-accent-ink!" : ""}`}
      >
        {filtered ? `New since ${since}` : "Filter"}
        <Chevron open={open} down />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Triage filter"
          className="animate-drop-in absolute bottom-full left-0 z-30 mb-1 w-72 max-w-[calc(100vw-2rem)] origin-bottom-left space-y-3 rounded-xl border border-line bg-cream p-3 text-sm text-ink shadow-lg"
        >
          {since && (
            <div className="space-y-1.5">
              <p className="text-xs text-muted">Queue cleared {since}.</p>
              <div className="flex gap-1.5">
                <button onClick={() => onShowOlder(false)} aria-pressed={cutoff.applies} className="btn">
                  Only new mail
                </button>
                <button onClick={() => onShowOlder(true)} aria-pressed={!cutoff.applies} className="btn">
                  Show older too
                </button>
              </div>
            </div>
          )}
          <div className={`space-y-1.5 ${since ? "border-t border-line pt-3" : ""}`}>
            <p className="text-xs text-muted">Nothing here needs you? Clear it all: only mail that arrives after now shows.</p>
            <button
              disabled={!canClear}
              onClick={() => {
                setOpen(false);
                void onClearQueue();
              }}
              className="btn btn-warn"
            >
              Clear queue
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function DraggableRow({
  i,
  card,
  hideLabelId,
  tag,
  flag,
  onOpen,
  actions,
}: {
  i: number;
  card: BoardEmail;
  hideLabelId?: string;
  tag?: string;
  flag?: string;
  onOpen: (threadId: string) => void;
  actions: RowAction[];
}) {
  // Dragged out, never dropped on: anything let go over the dock lands on the dock itself.
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useSortable({
    id: `t:${card.threadId}`,
    disabled: { droppable: true },
    attributes: { role: "listitem" },
  });
  return (
    <Row
      i={i}
      card={card}
      hideLabelId={hideLabelId}
      tag={tag}
      flag={flag}
      plain={isPlainEmail(card)}
      when={card.date}
      onOpen={onOpen}
      actions={actions}
      dragProps={{
        // The row is its own handle, so Enter on a button inside it still presses the button.
        ref: (node) => {
          setNodeRef(node);
          setActivatorNodeRef(node);
        },
        ...attributes,
        ...listeners,
      }}
      dragging={isDragging}
    />
  );
}

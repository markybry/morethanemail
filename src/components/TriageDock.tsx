"use client";

import { useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, useSortable } from "@dnd-kit/sortable";
import type { BoardEmail } from "@/lib/types";
import { UNSORTED } from "./EmailPanel";
import { isPlainEmail, Row } from "./ListView";

// Droppable id of the dock; the board reads it as "lane:" + the unsorted column.
export const DOCK_ID = `lane:${UNSORTED}`;
const OPEN_KEY = "mte.triageOpen";
const TRAY_KEY = "mte.trayOpen";
// Rows stay where they are while one is dragged out (the list is by date).
const noShift = () => null;

// A fold that remembers whether it was open.
function useFold(key: string, initial: boolean) {
  const [open, setOpen] = useState(() => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? initial : v === "1";
    } catch {
      return initial;
    }
  });
  const toggle = () => {
    try {
      localStorage.setItem(key, open ? "0" : "1");
    } catch {}
    setOpen(!open);
  };
  return [open, toggle] as const;
}
// So a link to the dock shows its mail even if it was folded last time.
export function unfoldTriage() {
  try {
    localStorage.setItem(OPEN_KEY, "1");
  } catch {}
}

// What a row still to triage can do, without opening it first.
export type Triage = {
  firstLaneName: string | null; // the board's first status, if it has one
  addToBoard: (threadId: string) => void;
  file: (threadId: string) => void; // asks for a label first when it has none
  trash: (threadId: string) => void; // to Gmail's Trash, with undo
};
// Rows with a tag (sent mail) only get Delete.
function triageActions(t: Triage, e: BoardEmail, tag: string | undefined) {
  const out: { label: string; run: () => void }[] = [];
  if (!tag && t.firstLaneName) out.push({ label: `+ ${t.firstLaneName}`, run: () => t.addToBoard(e.threadId) });
  if (!tag && !e.hidden) out.push({ label: "File", run: () => t.file(e.threadId) });
  if (!e.local) out.push({ label: "Delete", run: () => t.trash(e.threadId) });
  return out;
}

// Under the lanes: the mail still to triage, dragged straight up into a status.
// The board only shows it when there is something in it.
export function TriageDock({
  ids,
  trayIds,
  emails,
  isInbox,
  hideLabelId,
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
  emails: Record<string, BoardEmail>;
  isInbox: boolean;
  hideLabelId?: string;
  triage: Triage;
  tagOf: (threadId: string) => string | undefined;
  cutoff: { from: string | null; applies: boolean };
  onOpen: (threadId: string) => void;
  onAllowSender: (threadId: string) => Promise<void>; // that sender skips the tray from now on
  onIgnoreSender: (threadId: string) => Promise<void>;
  onClearQueue: () => Promise<void>;
  onShowOlder: (on: boolean) => void;
}) {
  const [open, toggle] = useFold(OPEN_KEY, true);
  const [trayOpen, toggleTray] = useFold(TRAY_KEY, false);
  const { setNodeRef, isOver } = useDroppable({ id: DOCK_ID });
  const trayUnread = trayIds.filter((id) => emails[id]?.unread).length;
  const row = (id: string, i: number, tag: string | undefined, more: { label: string; run: () => void }[] = []) => {
    const e = emails[id];
    if (!e) return null;
    return (
      <DraggableRow
        key={id}
        i={i}
        card={e}
        hideLabelId={hideLabelId}
        tag={tag}
        onOpen={onOpen}
        actions={[...triageActions(triage, e, tag), ...more]}
      />
    );
  };
  return (
    <section
      ref={setNodeRef}
      id="col-inbox"
      aria-label="To triage"
      className={`paper z-10 flex max-h-[42%] shrink-0 flex-col border-t-2 shadow-[0_-6px_16px_-10px_rgb(0_0_0/0.35)] transition-colors ${
        isOver ? "border-terracotta" : "border-line-strong"
      }`}
    >
      {ids.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-1.5">
          <button onClick={toggle} aria-expanded={open} className="btn" title={open ? "Fold it away" : "Show the mail to triage"}>
            <span className="glyph">{open ? "▾" : "▸"}</span> {isInbox ? "Inbox to triage" : "To triage"}
          </button>
          <span className="text-xs text-muted">{ids.length}</span>
          {open && <span className="text-xs text-muted max-md:hidden">Drag up into a status</span>}
          {cutoff.from && (
            <span className="text-xs text-muted">
              Cleared {new Date(cutoff.from).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}{" "}
              <button onClick={() => onShowOlder(cutoff.applies)} className="btn">
                {cutoff.applies ? "Show older" : "Only new mail"}
              </button>
            </span>
          )}
          <button
            onClick={() => void onClearQueue()}
            className="btn ml-auto"
            title="Nothing here needs you: clear it all. Only mail that arrives after now shows."
          >
            Clear queue
          </button>
        </div>
      )}
      {/* The last one being dragged out: the dock waits for the drop before it goes. */}
      {ids.length === 0 && trayIds.length === 0 && <p className="px-4 py-1.5 text-sm text-muted">Drop here to leave it in triage.</p>}
      <SortableContext items={[...ids, ...trayIds].map((t) => `t:${t}`)} strategy={noShift}>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {open && ids.length > 0 && <ul className="space-y-1.5 px-4 pb-2 max-md:px-3">{ids.map((id, i) => row(id, i, tagOf(id)))}</ul>}
          {/* Gmail's Updates, Promotions, Social and Forums mail: skimmed here without burying real mail. */}
          {trayIds.length > 0 && (
            <div className={ids.length > 0 ? "border-t border-dashed border-line-strong" : ""}>
              <div className="flex items-center gap-2 px-4 py-1.5">
                <button
                  onClick={toggleTray}
                  aria-expanded={trayOpen}
                  className="btn"
                  title="Mail Gmail sorted into Updates, Promotions, Social or Forums"
                >
                  <span className="glyph">{trayOpen ? "▾" : "▸"}</span> Updates &amp; promotions
                </button>
                <span className="text-xs text-muted">
                  {trayIds.length}
                  {trayUnread > 0 && ` · ${trayUnread} unread`}
                </span>
              </div>
              {trayOpen && (
                <>
                  <p className="px-4 pb-1 text-xs text-muted">
                    &ldquo;Always show&rdquo; moves a sender up with your main mail; &ldquo;Ignore&rdquo; drops them from the Inbox. Both are undone
                    in Settings.
                  </p>
                  <ul className="space-y-1.5 px-4 pb-2 max-md:px-3">
                    {trayIds.map((id, i) =>
                      row(id, i, undefined, [
                        { label: "Always show sender", run: () => void onAllowSender(id) },
                        { label: "Ignore sender", run: () => void onIgnoreSender(id) },
                      ]),
                    )}
                  </ul>
                </>
              )}
            </div>
          )}
        </div>
      </SortableContext>
    </section>
  );
}

function DraggableRow({
  i,
  card,
  hideLabelId,
  tag,
  onOpen,
  actions,
}: {
  i: number;
  card: BoardEmail;
  hideLabelId?: string;
  tag?: string;
  onOpen: (threadId: string) => void;
  actions: { label: string; run: () => void }[];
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

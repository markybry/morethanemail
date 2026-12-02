"use client";

import { useDroppable } from "@dnd-kit/core";
import { SortableContext, useSortable } from "@dnd-kit/sortable";
import type { BoardEmail } from "@/lib/types";
import { UNSORTED } from "./EmailPanel";
import { useStoredFlag } from "@/lib/stored";
import { useBottomOpen, useLeftOpen } from "@/lib/panels";
import { FoldHeader } from "./PanelToggle";
import { isPlainEmail, Row, type RowAction } from "./ListView";
import { heightVar, ResizeHandle, useStoredWidth } from "./Resizable";

// Droppable id of the dock; the board reads it as "lane:" + the unsorted column.
export const DOCK_ID = `lane:${UNSORTED}`;
const TRAY_KEY = "mte.trayOpen";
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
// The board only shows it when there is something in it, and (on a desktop) its
// toggle is on; on a phone it folds to its header instead.
export function TriageDock({
  ids,
  trayIds,
  flagOf,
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
  flagOf: (threadId: string) => string | undefined; // why tray mail may matter ("Important", "Known sender"); those come first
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
  const [open, toggle] = useBottomOpen();
  const [sidebar] = useLeftOpen();
  const [trayOpen, toggleTray] = useStoredFlag(TRAY_KEY, false);
  // 0: as tall as its mail, up to 42%, until dragged to a height (desktop only).
  const height = useStoredWidth("mte.h.triage", 0, 96, 4000);
  const { setNodeRef, isOver } = useDroppable({ id: DOCK_ID });
  const trayUnread = trayIds.filter((id) => emails[id]?.unread).length;
  // Flagged tray mail shows even with the tray folded.
  const trayFlagged = trayIds.filter((id) => flagOf(id));
  const trayShown = trayOpen ? trayIds : trayFlagged;
  const row = (id: string, i: number, tag: string | undefined, more: RowAction[] = [], flag?: string) => {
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
      style={height.width ? heightVar(height.width) : undefined}
      className={`paper relative z-10 flex shrink-0 flex-col border-t-2 shadow-[0_-6px_16px_-10px_rgb(0_0_0/0.35)] transition-colors ${
        height.width ? "max-h-[42%] md:h-[var(--h)] md:max-h-[calc(100%-6rem)]" : "max-h-[42%]"
      } ${isOver ? "border-terracotta" : "border-line-strong"}`}
    >
      <ResizeHandle
        edge="top"
        width={height.width}
        onResize={height.setWidth}
        onDone={height.save}
        onReset={height.reset}
        label="Resize triage"
      />
      {ids.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-1.5">
          <FoldHeader title={isInbox ? "Inbox to triage" : "To triage"} open={open} onToggle={toggle} className="md:hidden" />
          <h2 className="text-sm font-semibold text-walnut max-md:hidden">{isInbox ? "Inbox to triage" : "To triage"}</h2>
          <span className="text-xs text-muted">{ids.length}</span>
          <span className="text-xs text-muted max-md:hidden">Drag up into a status, hold over a card to link them{sidebar && ", or onto the sidebar to file"}</span>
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
            className="btn btn-warn ml-auto"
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
              <FoldHeader
                title="Updates & promotions"
                open={trayOpen}
                onToggle={toggleTray}
                hint="Mail Gmail sorted into Updates, Promotions, Social or Forums"
                className="px-4 py-1.5"
              >
                <span className="text-xs text-muted">
                  {trayIds.length}
                  {trayFlagged.length > 0 && ` · ${trayFlagged.length} worth a look`}
                  {trayUnread > 0 && ` · ${trayUnread} unread`}
                </span>
              </FoldHeader>
              {trayOpen && (
                <p className="px-4 pb-1 text-xs text-muted">
                  Starred mail and threads you&rsquo;ve replied in show with your main mail. Mail Gmail marked Important, or from a sender
                  you&rsquo;ve filed or worked on before, comes first. &ldquo;Always show&rdquo; moves a sender up; &ldquo;Ignore&rdquo; drops them
                  from the Inbox. All are undone in Settings.
                </p>
              )}
              {trayShown.length > 0 && (
                <ul className="space-y-1.5 px-4 pb-2 max-md:px-3">
                  {trayShown.map((id, i) =>
                    row(
                      id,
                      i,
                      undefined,
                      [
                        { label: "Always show sender", run: () => void onAllowSender(id), tone: "add" },
                        { label: "Ignore sender", run: () => void onIgnoreSender(id), tone: "warn" },
                      ],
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

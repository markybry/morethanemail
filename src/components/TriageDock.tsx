"use client";

import { useDroppable } from "@dnd-kit/core";
import { SortableContext, useSortable } from "@dnd-kit/sortable";
import type { BoardEmail } from "@/lib/types";
import { UNSORTED } from "./EmailPanel";
import { useStoredFlag } from "@/lib/stored";
import { useLeftOpen, useTriageOpen } from "@/lib/panels";
import { FoldHeader } from "./PanelToggle";
import { isPlainEmail, Row, type RowAction } from "./ListView";
import { useMail } from "./MailContext";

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

// First in the side panel, where most of the reading happens: the mail still to
// triage, dragged across into a status. Folded (its chevron), it's just its
// header (mail can still be dropped on it).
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
  onOpen,
  onGmail,
  onAllowSender,
  onIgnoreSender,
}: {
  ids: string[]; // not in a status, Done or filed
  trayIds: string[]; // the Inbox's Updates/Promotions/Social/Forums mail, folded away
  flagOf: (threadId: string) => string | undefined; // a badge for why a row is where it is ("Interesting?", "Known sender")
  emails: Record<string, BoardEmail>;
  isInbox: boolean;
  hideLabelId?: string;
  holding: boolean; // its last row is being dragged out
  source?: TriageSource;
  triage: Triage;
  tagOf: (threadId: string) => string | undefined;
  onOpen: (threadId: string) => void;
  onGmail: (threadId: string) => void; // a double-click on a row
  onAllowSender: (threadId: string) => Promise<void>; // that sender skips the tray from now on
  onIgnoreSender: (threadId: string) => Promise<void>;
}) {
  const [open, toggle] = useTriageOpen();
  const [sidebar] = useLeftOpen();
  const [trayOpen, toggleTray] = useStoredFlag(TRAY_KEY, false);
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
        onGmail={onGmail}
        actions={[...triageActions(triage, e, tag, sidebar), ...more]}
      />
    );
  };
  return (
    <section
      ref={setNodeRef}
      id="col-inbox"
      aria-label="To triage"
      className={`border-2 transition-colors ${isOver ? "border-terracotta bg-accent-soft/40" : "border-transparent"}`}
    >
      {(ids.length > 0 || trayIds.length > 0 || source) && (
        <div
          className="flex flex-wrap items-center gap-2 px-3 py-1.5"
          title={`Drag mail into a status, hold it over a card to link them${sidebar ? ", or drop it on a label in the sidebar to file it" : ""}`}
        >
          <FoldHeader title={isInbox ? "Inbox to triage" : "To triage"} open={open} onToggle={toggle} hint={open ? "Fold triage down" : "Show triage"}>
            <span className="text-xs text-muted">
              {ids.length}
              {!open && trayIds.length > 0 && ` · ${trayIds.length} updates`}
            </span>
          </FoldHeader>
          {source && <SourcePicker {...source} />}
        </div>
      )}
      {/* The last one being dragged out: the dock waits for the drop before it goes. */}
      {(open || !source) && ids.length === 0 && trayIds.length === 0 && (
        <p className="px-3 py-1.5 text-sm text-muted">
          {holding || !source ? "Drop here to leave it in triage." : isInbox ? "Nothing in the Inbox to triage." : "Nothing for this label to triage."}
        </p>
      )}
      <SortableContext items={[...ids, ...trayIds].map((t) => `t:${t}`)} strategy={noShift}>
        <div>
          {open && ids.length > 0 && (
            <ul className="space-y-1.5 px-3 pb-2">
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
                className="px-3 py-1.5"
              >
                <span className="text-xs text-muted">
                  {trayIds.length}
                  {trayUnread > 0 && ` · ${trayUnread} unread`}
                </span>
              </FoldHeader>
              {trayOpen && (
                <p className="px-3 pb-1 text-xs text-muted">
                  Mail Gmail marks Important, mail from senders you know, starred mail and replies are already up with your main mail.
                </p>
              )}
              {trayOpen && (
                <ul className="space-y-1.5 px-3 pb-2">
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
// What triage shows: the whole Inbox, this board's label, or any label picked
// for the work in hand (PAL now, Personal later). A label brings its own mail
// not on the board yet, and Inbox mail from senders seen on that label.
export type TriageSource = {
  labelId: string; // the label shown, or INBOX
  choice: string; // as stored: INBOX, "here" (this board's label) or a label id
  here?: { id: string; name: string }; // the label this board is seen through
  onChoose: (choice: string) => void;
};

function SourcePicker({ labelId, choice, here, onChoose }: TriageSource) {
  const { labels, pinned } = useMail();
  const pinnedLabels = pinned.map((id) => labels.find((l) => l.id === id)).filter((l) => !!l);
  const show = (name: string) => name.split("/").join(" › ");
  const value = choice === "here" && here ? "here" : labelId;
  return (
    <label className="inline-flex min-w-0 shrink items-center gap-1 text-xs text-muted" title="Which mail triage shows: the Inbox, or one label's (with Inbox mail from its senders)">
      <span className="shrink-0">Showing</span>
      <select
        value={value}
        onChange={(e) => onChoose(e.target.value)}
        aria-label="Triage shows"
        className="field max-w-[12rem] min-w-0 truncate rounded-full px-2 py-0.5 text-xs font-semibold text-walnut"
      >
        <option value="INBOX">Inbox (everything)</option>
        {here && <option value="here">{show(here.name)} (this board)</option>}
        {pinnedLabels.length > 0 && (
          <optgroup label="Pinned">
            {pinnedLabels.map((l) => (
              <option key={`p:${l.id}`} value={l.id}>
                {show(l.name)}
              </option>
            ))}
          </optgroup>
        )}
        <optgroup label="Labels">
          {labels.map((l) => (
            <option key={l.id} value={l.id}>
              {show(l.name)}
            </option>
          ))}
        </optgroup>
      </select>
    </label>
  );
}

function DraggableRow({
  i,
  card,
  hideLabelId,
  tag,
  flag,
  onOpen,
  onGmail,
  actions,
}: {
  i: number;
  card: BoardEmail;
  hideLabelId?: string;
  tag?: string;
  flag?: string;
  onOpen: (threadId: string) => void;
  onGmail: (threadId: string) => void;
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
      onGmail={onGmail}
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

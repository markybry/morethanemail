"use client";

import { useDroppable } from "@dnd-kit/core";
import { SortableContext, useSortable } from "@dnd-kit/sortable";
import type { BoardEmail } from "@/lib/types";
import { UNSORTED } from "./EmailPanel";
import { useStoredFlag } from "@/lib/stored";
import { useLeftOpen, useTriageOpen } from "@/lib/panels";
import { FoldHeader } from "./PanelToggle";
import { isPlainEmail, Row, type RowAction } from "./ListView";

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
  since,
  onSince,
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
  // Seen through a label: triage shows that label's mail, or the whole Inbox.
  source?: { label: string; inbox: boolean; onToggle: () => void };
  triage: Triage;
  tagOf: (threadId: string) => string | undefined;
  since: string; // the date filter: yyyy-mm-dd, "" for none
  onSince: (day: string) => void;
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
      {(ids.length > 0 || trayIds.length > 0 || source || since) && (
        <div className="flex flex-wrap items-center gap-2 px-3 py-1.5">
          <FoldHeader title={isInbox ? "Inbox to triage" : "To triage"} open={open} onToggle={toggle} hint={open ? "Fold triage down" : "Show triage"}>
            <span className="text-xs text-muted">
              {ids.length}
              {!open && trayIds.length > 0 && ` · ${trayIds.length} updates`}
            </span>
          </FoldHeader>
          {source && <SourceSwitch {...source} />}
          {open && <SinceFilter since={since} onSince={onSince} />}
          {open && (
            <span className="w-full text-xs text-muted max-md:hidden">
              Drag into a status, hold over a card to link them{sidebar && ", or onto the sidebar to file"}
            </span>
          )}
        </div>
      )}
      {/* The last one being dragged out: the dock waits for the drop before it goes. */}
      {(open || !source) && ids.length === 0 && trayIds.length === 0 && (
        <p className="px-3 py-1.5 text-sm text-muted">
          {holding || !source ? "Drop here to leave it in triage." : since ? "Nothing to triage from that day on." : source.inbox ? "Nothing in the Inbox to triage." : `Nothing in ${source.label} to triage.`}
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

// Triage's date filter: only mail from a day on. Not set to start with; ✕ clears it.
function SinceFilter({ since, onSince }: { since: string; onSince: (day: string) => void }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-1.5 text-xs font-semibold ${since ? "border-terracotta bg-accent-soft text-accent-ink" : "border-line-strong bg-oat text-bark"}`}>
      <label className="flex items-center gap-1">
        From
        <input
          type="date"
          value={since}
          max={new Date().toLocaleDateString("en-CA")}
          onChange={(e) => onSince(e.target.value)}
          className="bg-transparent py-0.5 text-xs outline-none"
          aria-label="Only mail from this day on"
        />
      </label>
      {since && (
        <button onClick={() => onSince("")} className="px-0.5 text-sm leading-none hover:text-terracotta" aria-label="Clear the date filter" title="Show all dates">
          ✕
        </button>
      )}
    </span>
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

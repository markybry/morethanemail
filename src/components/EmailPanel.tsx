"use client";

import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { startNavigation } from "./NavProgress";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useExport } from "./useExport";
import { addChatToCard, addLink, addNote, createLabelForEmail, deleteLink, deleteNote, updateNote, removeMessageFromCard, createWorkspace, setEmailLabels, updateCard, updateTicket } from "@/app/actions";
import { searchMail } from "@/lib/reads";
import type { MailLabel } from "@/lib/mail";
import type { BoardEmail, ChatDTO, ThreadSnapshot } from "@/lib/types";
import { gmailLink, isLocalThread, senderName, shortDate, shortDay } from "@/lib/format";
import { cardLabelIds, senderAddress } from "@/lib/cards";
import { myAddresses, wrongSender } from "@/lib/sendFrom";
import { ThreadView } from "./ThreadView";
import { TaskList } from "./CardTasks";
import { Meetings } from "./CardMeetings";
import { AddButton, BoxedSections, ConfirmButton, EditableText, InlineEdit, KebabMenu, Section, type MenuItem } from "./ui";
import { Chevron } from "./PanelToggle";
import { CardBoardContext } from "./CardFace";
import { WaitingOnButton } from "./WaitingOn";
import { useMail } from "./MailContext";
import { LabelPicker } from "./LabelPicker";
import { LabelDot } from "./LabelDot";
import { readCaseUrl } from "@/lib/margo";
import { BriefFiles, CardBrief } from "./CardBrief";
import { CardHistory, CardProposals, type Decide } from "./Proposals";
import type { SplitPick, SplitTo } from "@/lib/splitCard";
import { SplitCardDialog } from "./SplitCard";
import { GroupCardsDialog } from "./GroupCards";
import { RelatedCards } from "./RelatedCards";
import { ChatImport } from "./ChatImport";
import { fetchChats } from "@/lib/reads";
import type { ProposalDTO } from "@/app/proposals";
import { GmailIcon } from "./GmailIcon";
import { watchCardFocus } from "@/lib/cardFocus";

export const UNSORTED = "__unsorted";

// Another card this one could be added to, with what's needed to rank it.
export type CardChoice = { threadId: string; title: string; status: string; labelIds: string[]; senders: string[] };

type Props = {
  email: BoardEmail;
  workspaceLabelId: string;
  onLabelsChange: (byThread: Record<string, string[]>) => void; // each changed thread's labels after
  onChange: (email: BoardEmail) => void;
  onRelabelled: (cards: BoardEmail[]) => void; // grouped under a label, this one among them
  onSeenThread: (threadId: string) => void;
  cardChoices: CardChoice[];
  onAddToCard: (cardThreadId: string) => Promise<string | undefined>; // returns an error, if any
  onAddThread: (thread: ThreadSnapshot) => Promise<string | undefined>;
  onRemoveThread: (threadId: string) => Promise<string | undefined>;
  onSplit: (pick: SplitPick, to: SplitTo) => Promise<string | undefined>;
  onDelete: () => Promise<void>; // only for tickets with no email
  onTrash: () => void; // a card with email: move its emails to Gmail's Trash
  onIgnoreSender?: () => void; // its sender's mail stays out of To do from now on (not for your own)
  onAcknowledge?: () => void; // its New or new-reply mark dealt with, without moving it
  proposals?: ProposalDTO[]; // changes agents proposed on it, waiting for the user
  onOpenCard?: (cardId: string) => void; // open another card (a related one) in its place
  onDecide?: Decide;
  onClose: () => void; // back to the board (its tab stays open)
  tabs?: React.ReactNode; // the open-cards strip, shown at the top on a phone
  nav?: CardNav; // stepping to the cards either side of it in its list
};

export type CardNav = { label: string; prev?: () => void; next?: () => void };

const snapshot = (e: BoardEmail): ThreadSnapshot => ({
  threadId: e.threadId,
  subject: e.subject,
  from: e.from,
  snippet: e.snippet,
  date: e.date,
  labelIds: e.labelIds,
});

// One card: its title, labels, summary and status, tasks, notes and links, and
// every email thread on it.
export function EmailPanel(p: Props) {
  const { email, onChange, onClose } = p;
  const cardBoard = useContext(CardBoardContext);
  const threads = email.threads.filter((t) => !isLocalThread(t.threadId));
  const emailCount = threads.length;
  const newest = threads[0];
  const { rightSender, me, sendFrom } = useMail();
  const right = rightSender(cardLabelIds(email));
  const wrong = threads.map((t) => wrongSender(t, right, myAddresses(me, sendFrom))).find(Boolean);
  const [splitting, setSplitting] = useState(false);
  const [grouping, setGrouping] = useState(false);
  const [splits, setSplits] = useState(0); // the related cards are asked for again after one
  const exporter = useExport(email.threadId);
  const head = useRef<HTMLElement>(null);
  const rail = useRef<HTMLElement>(null);
  const railTop = useStickyRail(rail, head);
  useEffect(() => watchCardFocus(email.threadId), [email.threadId]);
  const menu: MenuItem[] = [
    ...(emailCount > 0
      ? [
          {
            // One click, as dropping on Delete is: it comes with Undo.
            label: emailCount > 1 ? `Delete ${emailCount} emails` : "Delete email",
            tone: "danger" as const,
            hint: emailCount > 1 ? `Move all ${emailCount} emails to Gmail's Trash (Undo to bring them back)` : "Move to Gmail's Trash (Undo to bring it back)",
            run: p.onTrash,
          },
        ]
      : []),
    ...(email.local && emailCount === 0
      ? [{ label: "Delete ticket", tone: "danger" as const, confirm: "Delete for good?", run: p.onDelete }]
      : []),
    ...(emailCount > 0 && p.onIgnoreSender
      ? [
          {
            label: "Ignore sender",
            tone: "warn" as const,
            hint: `Keep mail from ${senderAddress(email.from)} out of To do from now on (Undo, or in Settings)`,
            run: p.onIgnoreSender,
          },
        ]
      : []),
    { label: "Split card…", hint: "Move chosen tasks, notes, emails and more to a new card or another one", run: () => setSplitting(true) },
    { label: "Group under a label…", hint: "It has grown into several cards: hold them together with a label of their own", run: () => setGrouping(true) },
    {
      label: exporter.busy ? "Preparing export…" : "Export (PDF + attachments)",
      hint: "Download this card as a PDF of everything on it, zipped with all its attachments",
      disabled: exporter.busy,
      run: exporter.run,
    },
  ];
  return (
    <CardPage onClose={onClose} top={p.tabs} nav={p.nav} title={email.title}>
      {/* Stays in view on a wide screen as the card scrolls. */}
      {splitting && (
        <SplitCardDialog
          email={email}
          choices={p.cardChoices}
          onClose={() => setSplitting(false)}
          onSplit={async (pick, to) => {
            const err = await p.onSplit(pick, to);
            if (!err) setSplits((n) => n + 1);
            return err;
          }}
          onGroup={() => setGrouping(true)}
        />
      )}
      {grouping && <GroupCardsDialog email={email} choices={p.cardChoices} here={p.workspaceLabelId} onCards={p.onRelabelled} onClose={() => setGrouping(false)} />}
      <header ref={head} className="border-b border-line bg-cream px-4 py-4 md:sticky md:top-0 md:z-20 md:px-8">
        <div>
          <div className="group/title flex items-start gap-3">
            <InlineEdit
              value={email.title}
              onSave={async (title) => {
                if (email.local) {
                  onChange({ ...email, subject: title, title });
                  await updateTicket(email.threadId, { subject: title });
                } else {
                  onChange({ ...email, title: title.trim() || email.subject });
                  await updateCard(email.threadId, { title });
                }
              }}
              className="min-w-0 flex-1 text-2xl font-semibold text-walnut"
            />
            {/* A hint that the title can be changed: click it. */}
            <span aria-hidden className="mt-1.5 shrink-0 text-muted opacity-0 transition-opacity group-hover/title:opacity-100">
              ✎
            </span>
            {p.nav && <StepThrough nav={p.nav} />}
          </div>
          {/* A ticket has labels too (kept in the app), with its linked emails' as well. */}
          <Labels email={email} here={p.workspaceLabelId} onLabelsChange={p.onLabelsChange} onClose={onClose}>
            {cardBoard && !email.done && <WaitingOnButton brief={email.brief} onClick={() => cardBoard.askWaiting(email.threadId)} />}
          </Labels>
          <StatusLine email={email} newest={newest} waiting={!cardBoard} />
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">
            {(email.newReply || email.fresh) && p.onAcknowledge && (
              // Reading it doesn't clear its New or replied mark: this does (or moving it, or answering).
              <button onClick={p.onAcknowledge} className="btn btn-add" title="Got it: dealt with for now. The next reply marks it again.">
                ✓ Acknowledge
              </button>
            )}
            {email.number !== null && <CardNumber number={email.number} />}
            <ListPicker threadId={email.threadId} />
            {email.local && emailCount === 0 ? (
              <span>Ticket · no email</span>
            ) : (
              <>
                {newest && (
                  <a href={gmailLink(newest.threadId)} target="_blank" rel="noreferrer" className="btn" title="Reply and work on it in Gmail">
                    <GmailIcon />
                    <span className="max-sm:hidden">{emailCount > 1 ? "Open newest in " : "Open in "}</span>Gmail
                  </a>
                )}
              </>
            )}
            {/* Gmail picks the address itself, so it's said here, before replying. */}
            {right.length > 0 && emailCount > 0 && (
              <span className={wrong ? "font-semibold text-bad-ink" : ""} title="Set for its label in Settings, under Send from">
                {wrong ? `⚠ Last sent from ${wrong}: use ${right.join(" or ")}` : `Reply from ${right.join(" or ")}`}
              </span>
            )}
            <KebabMenu label="More for this card" items={menu} />
            {exporter.error && <span className="text-xs text-red-700">{exporter.error}</span>}
          </div>
        </div>
      </header>

      {/* Laid out by the room the card has (not the window's width), using all of it:
          - narrow: one column, in the order below: anything waiting on you,
            description, tasks, brief, messages, notes, related, files, activity;
          - from 48rem: the conversation and notes on the left; on the right what it
            is and what to do (description, tasks, brief), then what's
            attached (related cards, files, agent activity);
          - from 88rem: three columns, the right side splitting in two.
          Every section folds. */}
      <BoxedSections.Provider value={true}>
        <div className="flex w-full flex-col gap-4 p-3 md:p-6 @3xl:grid @3xl:grid-cols-[minmax(0,1fr)_minmax(18rem,1fr)] @3xl:items-start @3xl:gap-6 @min-[88rem]:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          {/* What grows and is read: the conversation, notes. */}
          <div className="contents @3xl:flex @3xl:min-w-0 @3xl:flex-col @3xl:gap-4">
            <Slot order={0}>{p.proposals && p.onDecide && <CardProposals proposals={p.proposals} onDecide={p.onDecide} />}</Slot>
            <Slot order={5}>
              {/* One conversation: the latest email open with its reply beside it, then
                  earlier and linked emails as a line each, then WhatsApp; ways to add
                  more at the foot. */}
              <Section id="messages" title="Messages" count={emailCount + email.messages.length + email.tickets.length}>
                {newest ? (
                  <div>
                    <ThreadView
                      key={newest.threadId}
                      threadId={newest.threadId}
                      onLoaded={() => p.onSeenThread(newest.threadId)}
                      rightSender={right}
                      highlight={{ from: newest.from, date: newest.date, text: newest.snippet }}
                    />
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <a href={gmailLink(newest.threadId)} target="_blank" rel="noreferrer" className="btn" title="Reply to it in Gmail">
                        <GmailIcon />Reply in Gmail
                      </a>
                    </div>
                  </div>
                ) : (
                  email.messages.length === 0 && email.tickets.length === 0 && <p className="text-sm text-muted">No messages yet.</p>
                )}
                <Linked email={email} rightSender={right} newestId={newest?.threadId} onSeenThread={p.onSeenThread} onRemoveThread={p.onRemoveThread} />
                {email.messages.length > 0 && <Messages email={email} onChange={onChange} />}
                <div className="mt-3 flex flex-wrap items-start gap-1.5 border-t border-dashed border-line pt-3">
                  <AddEmail onCard={new Set(threads.map((t) => t.threadId))} onAdd={p.onAddThread} />
                  <AddToCard email={email} choices={email.local ? [] : p.cardChoices} onAdd={p.onAddToCard} />
                  <PasteChat email={email} onChange={onChange} />
                </div>
              </Section>
            </Slot>
            <Slot order={6}>
              <Notes email={email} onChange={onChange} />
            </Slot>
          </div>
          {/* What it is and what to do, then what's attached to it. */}
          {/* Stays in view as the conversation scrolls (see useStickyRail). */}
          <aside
            ref={rail}
            style={{ top: railTop }}
            className="contents @3xl:sticky @3xl:flex @3xl:min-w-0 @3xl:flex-col @3xl:gap-4 @min-[88rem]:grid @min-[88rem]:grid-cols-2 @min-[88rem]:items-start @min-[88rem]:gap-6">
            <div className="contents @min-[88rem]:flex @min-[88rem]:min-w-0 @min-[88rem]:flex-col @min-[88rem]:gap-4">
            <Slot order={1}>
              {email.local && (
                <TextBlock
                  title="Description"
                  value={email.snippet}
                  placeholder="Details, links, anything to remember…"
                  onSave={async (snippet) => {
                    await updateTicket(email.threadId, { snippet });
                    onChange({ ...email, snippet });
                  }}
                />
              )}
            </Slot>
            <Slot order={4}>
              <CardBrief email={email} snapshot={snapshot(email)} onChange={onChange} />
            </Slot>
            </div>
            {/* Tasks head their own column when there are three, so the brief's long lists don't bury them. */}
            <div className="contents @min-[88rem]:flex @min-[88rem]:min-w-0 @min-[88rem]:flex-col @min-[88rem]:gap-4">
            <Slot order={3}>
              <TaskList email={email} snapshot={snapshot(email)} onChange={onChange} />
            </Slot>
            <Slot order={7}>
              <RelatedCards key={splits} cardId={email.threadId} onOpen={p.onOpenCard} />
            </Slot>
            <Slot order={8}>
              <FilesSection email={email} onChange={onChange} />
            </Slot>
            <Slot order={9}>
              <CardHistory cardId={email.threadId} emails={threads.map((t) => ({ from: t.from, date: t.date, subject: t.subject }))} />
            </Slot>
            </div>
          </aside>
        </div>
      </BoxedSections.Provider>
    </CardPage>
  );
}

// Its links, less the Margo cases (those show in the brief).
const plainLinks = (email: BoardEmail) => email.links.filter((l) => !readCaseUrl(l.url));

// What's attached: documents, links and meetings. Each shows once it has
// something; until then it's a "+" to add one.
function FilesSection({ email, onChange }: { email: BoardEmail; onChange: (e: BoardEmail) => void }) {
  const [asked, setAsked] = useState<Set<"docs" | "links" | "meetings">>(new Set());
  const ask = (k: "docs" | "links" | "meetings") => setAsked((prev) => new Set(prev).add(k));
  const docs = email.brief.files.length > 0 || asked.has("docs");
  const linkCount = plainLinks(email).length;
  const links = linkCount > 0 || asked.has("links");
  const meetings = email.events.length > 0 || asked.has("meetings");
  return (
    <Section id="files" title="Files" count={email.brief.files.length + linkCount + email.events.length}>
      {docs && <BriefFiles email={email} onChange={onChange} />}
      {links && <Links email={email} onChange={onChange} />}
      {meetings && <Meetings email={email} snapshot={snapshot(email)} onChange={onChange} />}
      {!(docs && links && meetings) && (
        <div className={`flex flex-wrap gap-1.5 ${docs || links || meetings ? "mt-3" : ""}`}>
          {!docs && <AddButton label="Document" onClick={() => ask("docs")} title="A Drive path, web address or folder on your computer" />}
          {!links && <AddButton label="Link" onClick={() => ask("links")} />}
          {!meetings && <AddButton label="Meeting" onClick={() => ask("meetings")} title="Link a Google Calendar event to this card" />}
        </div>
      )}
    </Section>
  );
}

// Where the card stands, in a line: what you'd otherwise read three sections
// for when switching to it. Nothing to say, no line.
function StatusLine({ email, newest, waiting }: { email: BoardEmail; newest?: { from: string; date: string }; waiting: boolean }) {
  const { brief } = email;
  const open = email.tasks.filter((t) => !t.done);
  const today = new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, local
  const next = open.filter((t) => t.dueDate).sort((a, b) => a.dueDate!.localeCompare(b.dueDate!))[0];
  const overdue = !!next?.dueDate && (next.dueTime ? new Date(next.dueDate) < new Date() : next.dueDate.slice(0, 10) < today);
  const parts: React.ReactNode[] = [];
  if (email.newReply) parts.push(<span className="font-semibold text-accent-ink">New reply</span>);
  // Said by the button beside the labels, where there is one.
  if (brief.waitingOn && waiting)
    parts.push(
      <span>
        Waiting on <span className="font-semibold text-walnut">{brief.waitingOn}</span>
        {brief.waitingSince && ` since ${shortDay(brief.waitingSince)}`}
        {brief.waitingUntil && ` until ${shortDay(brief.waitingUntil)}`}
        {brief.waitingOn !== "me" && brief.chasedAt && `, last chased ${shortDay(brief.chasedAt)}`}
      </span>,
    );
  if (open.length)
    parts.push(
      <span>
        {open.length} open task{open.length === 1 ? "" : "s"}
        {next?.dueDate &&
          (overdue ? (
            <span className="font-semibold text-bad-ink">, overdue since {next.dueTime ? shortDate(next.dueDate) : shortDay(next.dueDate)}</span>
          ) : (
            `, next due ${next.dueTime ? shortDate(next.dueDate) : shortDay(next.dueDate)}`
          ))}
      </span>,
    );
  if (newest)
    parts.push(
      <span>
        Last email from {senderName(newest.from)}, {shortDate(newest.date)}
      </span>,
    );
  if (!parts.length) return null;
  return (
    <p className="mt-1 text-sm text-bark">
      {parts.map((part, i) => (
        <span key={i}>
          {i > 0 && <span className="text-faint"> · </span>}
          {part}
        </span>
      ))}
    </p>
  );
}

// Where a section goes when the columns run together (one column, or messages
// and notes sharing the left one). Tailwind needs each class written out whole.
const ORDER = ["order-0", "order-1", "order-2", "order-3", "order-4", "order-5", "order-6", "order-7", "order-8", "order-9"];
function Slot({ order, children }: { order: number; children: React.ReactNode }) {
  // A section with nothing to show renders nothing: then its slot takes no room.
  return <div className={`min-w-0 empty:hidden ${ORDER[order]}`}>{children}</div>;
}

// The card fills the board's place (the whole screen on a phone), with the board
// kept as it was underneath. Esc goes back to the board (the card stays in its
// tab); [ and ] step to the card before or after it in its list. Focus moves to
// the card as it opens, so the keyboard and screen readers start there.
function CardPage({ onClose, top, nav, title, children }: { onClose: () => void; top?: React.ReactNode; nav?: CardNav; title: string; children: React.ReactNode }) {
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    page.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      // Not while typing (a half-written note would go with the page), nor while a menu or a
      // dialog is open over the card: Esc is theirs (menus also mark it handled).
      if (el?.closest('input, textarea, select, [contenteditable=true], [role="dialog"]') || document.querySelector('[role="menu"], [role="dialog"]')) return;
      if (e.key === "Escape") onClose();
      else if (e.key === "[" && nav?.prev) nav.prev();
      else if (e.key === "]" && nav?.next) nav.next();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, nav]);
  return (
    <div
      ref={page}
      tabIndex={-1}
      role="region"
      aria-label={`Card: ${title}`}
      className="animate-fade-in z-30 flex flex-col bg-paper outline-none max-md:fixed max-md:inset-0 max-md:z-40 md:absolute md:inset-x-0 md:top-10 md:bottom-0"
    >
      {top && <div className="md:hidden">{top}</div>}
      <div data-card-scroll className="@container min-h-0 flex-1 overflow-y-auto">{children}</div>
    </div>
  );
}

// Where the right-hand column sticks as the card scrolls: just under the header
// when it fits on screen; when it's taller, by its foot, so it scrolls along
// until its end is in view and nothing in it is ever out of reach.
function useStickyRail(rail: React.RefObject<HTMLElement | null>, head: React.RefObject<HTMLElement | null>) {
  const [top, setTop] = useState<number>();
  useEffect(() => {
    const el = rail.current;
    const scroller = el?.closest<HTMLElement>("[data-card-scroll]");
    if (!el || !scroller) return;
    const update = () => {
      const h = head.current && getComputedStyle(head.current).position === "sticky" ? head.current.offsetHeight : 0;
      const room = scroller.clientHeight - h - 32;
      setTop(h + 16 + Math.min(0, room - el.offsetHeight));
    };
    const watch = new ResizeObserver(update);
    watch.observe(el);
    watch.observe(scroller);
    if (head.current) watch.observe(head.current);
    update();
    return () => watch.disconnect();
  }, [rail, head]);
  return top;
}

// ← → through the cards in the same list as this one.
function StepThrough({ nav }: { nav: CardNav }) {
  return (
    <div className="flex shrink-0 items-center gap-1 pt-1">
      <span className="mr-1 text-xs text-muted max-md:hidden">{nav.label}</span>
      <button onClick={nav.prev} disabled={!nav.prev} className="btn btn-icon disabled:opacity-40" aria-label="Previous card in this list" title="Previous card in this list ([)">
        ←
      </button>
      <button onClick={nav.next} disabled={!nav.next} className="btn btn-icon disabled:opacity-40" aria-label="Next card in this list" title="Next card in this list (])">
        →
      </button>
    </div>
  );
}

// The card's number, to refer to it by (the title can change). A click copies "#42".
function CardNumber({ number }: { number: number }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => {
        void navigator.clipboard?.writeText(`#${number}`).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        });
      }}
      className="btn font-mono"
      title="This card's number: it never changes. Click to copy it; search #number to find the card"
    >
      {copied ? "Copied" : `#${number}`}
    </button>
  );
}

// A block of text kept on the card: a ticket's description. Shown as text;
// empty, a "+" to write one.
function TextBlock({ title, value, placeholder, onSave }: { title: string; value: string; placeholder: string; onSave: (v: string) => Promise<void> }) {
  const [adding, setAdding] = useState(false);
  return (
    <Section title={title}>
      {value.trim() || adding ? (
        <EditableText label={title.toLowerCase()} value={value} placeholder={placeholder} rows={4} startEditing={adding} onDone={() => setAdding(false)} onSave={onSave} />
      ) : (
        <AddButton label={title} onClick={() => setAdding(true)} />
      )}
    </Section>
  );
}

// Put this card's email(s) inside another card. Cards sharing a label or a
// sender with this one are listed first.
function AddToCard({ email, choices, onAdd }: { email: BoardEmail; choices: CardChoice[]; onAdd: (cardThreadId: string) => Promise<string | undefined> }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ranked = useMemo(() => {
    const mine = new Set(cardLabelIds(email).filter((id) => id.startsWith("Label_")));
    const senders = new Set(email.threads.map((t) => senderAddress(t.from)));
    const q = query.trim().toLowerCase();
    return choices
      .filter((c) => c.threadId !== email.threadId)
      .filter((c) => !q || c.title.toLowerCase().includes(q))
      .map((c) => ({ c, score: c.labelIds.filter((id) => mine.has(id)).length * 2 + (c.senders.some((s) => senders.has(s)) ? 1 : 0) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map((x) => x.c);
  }, [choices, email, query]);

  if (choices.length === 0) return null;
  if (!open)
    return (
      <button onClick={() => setOpen(true)} className="btn btn-add">
        ⊕ Add to another card…
      </button>
    );
  return (
    <div className="w-full rounded-lg border border-line p-2">
      <div className="mb-1 flex items-center">
        <h4 className="text-sm font-semibold text-walnut">Add to another card</h4>
        <button onClick={() => setOpen(false)} className="btn ml-auto">
          Cancel
        </button>
      </div>
      <p className="mb-2 text-xs text-muted">This card&apos;s email, notes and next actions move into the card you pick, and it gets that card&apos;s labels.</p>
      <input
        autoFocus
        value={query}
        disabled={busy}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Find a card…"
        className="field w-full rounded-xl px-2.5 py-1.5 text-sm"
      />
      <div className="mt-2 space-y-1">
        {ranked.map((c) => (
          <button
            key={c.threadId}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError("");
              const err = await onAdd(c.threadId);
              setBusy(false);
              if (err) setError(err);
            }}
            className="flex w-full items-baseline gap-2 rounded-lg px-2 py-1 text-left text-sm hover:bg-oat disabled:opacity-50"
          >
            <span className="min-w-0 flex-1 truncate text-walnut">{c.title}</span>
            <span className="shrink-0 text-xs text-muted">{c.status}</span>
          </button>
        ))}
        {ranked.length === 0 && <p className="text-sm text-muted">No cards match.</p>}
      </div>
      {error && <p className="mt-1 text-sm text-red-600">{error}</p>}
    </div>
  );
}

// What is linked to the card: its emails (newest first) and any tickets, each a
// line that opens here. More emails can be found and added, or the whole card
// added to another.
function Linked({
  email,
  rightSender,
  newestId,
  onSeenThread,
  onRemoveThread,
}: {
  email: BoardEmail;
  rightSender: string[];
  newestId?: string; // shown open above: not listed again
  onSeenThread: (threadId: string) => void;
  onRemoveThread: (threadId: string) => Promise<string | undefined>;
}) {
  const threads = email.threads.filter((t) => !isLocalThread(t.threadId));
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const listed = threads.filter((t) => t.threadId !== newestId);
  const count = listed.length + email.tickets.length;
  const split = (threadId: string) => (
    <ConfirmButton
      label="Unlink"
      confirmLabel="Unlink into its own card?"
      tone="warn"
      small
      onConfirm={async () => {
        const err = await onRemoveThread(threadId);
        if (err) setError(err);
      }}
    />
  );
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    count > 0 && (
    <div className="mt-3">
      <p className="mb-1 text-xs font-bold tracking-wide text-muted uppercase">{newestId ? "Earlier and linked" : "Linked"}</p>
        <div className="space-y-1.5">
          {listed.map((t) => (
            <div key={t.threadId} className="box rounded-lg border border-line">
              <div className="flex items-center gap-2 px-3 py-1.5 text-sm">
                <button onClick={() => toggle(t.threadId)} className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-expanded={open.has(t.threadId)}>
                  <span aria-hidden className="btn btn-icon shrink-0">
                    <Chevron open={open.has(t.threadId)} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className={`min-w-0 truncate ${t.newReply ? "font-bold text-walnut" : "font-semibold text-ink"}`}>✉ {t.subject}</span>
                      {t.newReply && <span className="shrink-0 text-xs font-semibold text-accent-ink">new reply</span>}
                    </span>
                    <span className="block truncate text-xs text-bark">
                      {senderName(t.from)} · {shortDate(t.date)} · {t.snippet}
                    </span>
                  </span>
                </button>
                <a href={gmailLink(t.threadId)} target="_blank" rel="noreferrer" className="btn shrink-0">
                  <GmailIcon />Gmail
                </a>
                {t.threadId !== email.threadId && split(t.threadId)}
              </div>
              {open.has(t.threadId) && (
                <div className="border-t border-line p-2">
                  <ThreadView threadId={t.threadId} rightSender={rightSender} onLoaded={() => onSeenThread(t.threadId)} />
                </div>
              )}
            </div>
          ))}
          {email.tickets.map((t) => (
            <div key={t.threadId} className="box flex items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold text-ink">✎ {t.title}</span>
                {t.text && <span className="line-clamp-2 text-xs text-bark">{t.text}</span>}
              </span>
              {split(t.threadId)}
            </div>
          ))}
        </div>
      {error && <p className="mt-1 text-sm text-red-600">{error}</p>}
    </div>
    )
  );
}

// Search all mail for an email that belongs on this card.
function AddEmail({ onCard, onAdd }: { onCard: Set<string>; onAdd: (thread: ThreadSnapshot) => Promise<string | undefined> }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<BoardEmail[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!open)
    return (
      <button onClick={() => setOpen(true)} className="btn btn-add">
        + Add an email
      </button>
    );
  return (
    <div className="w-full space-y-2">
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          const res = await searchMail(query);
          setBusy(false);
          if (res.error) setError(res.error);
          setResults(res.emails);
        }}
      >
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search all mail (sender, subject, words)…"
          className="field min-w-0 flex-1 rounded-xl px-2.5 py-1.5 text-sm"
        />
        <button disabled={busy || !query.trim()} className="btn-press rounded-xl bg-oat px-3 text-sm font-semibold text-bark disabled:opacity-50">
          {busy ? "…" : "Search"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="btn">
          Cancel
        </button>
      </form>
      {results && (
        <div className="space-y-1">
          {results.length === 0 && <p className="text-sm text-muted">Nothing found.</p>}
          {results.map((r) => {
            const here = onCard.has(r.threadId);
            const elsewhere = !here && (!!r.partOf || r.threads.length > 1);
            return (
              <div key={r.threadId} className="flex items-baseline gap-2 rounded-lg px-2 py-1 text-sm hover:bg-oat">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-walnut">{r.subject}</span>
                  <span className="block truncate text-xs text-muted">
                    {senderName(r.from)} · {shortDate(r.date)}
                    {elsewhere && " · on another card"}
                  </span>
                </span>
                {here ? (
                  <span className="shrink-0 text-xs text-muted">On this card</span>
                ) : (
                  <button
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError("");
                      const err = await onAdd(snapshot(r));
                      setBusy(false);
                      if (err) setError(err);
                      else setResults((prev) => prev?.filter((x) => x.threadId !== r.threadId) ?? null);
                    }}
                    className="btn-press shrink-0 rounded-lg btn-add px-2 py-0.5 text-xs font-bold disabled:opacity-50"
                  >
                    Add
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}

// The card's Gmail labels: add or remove one here and it's
// applied in Gmail. Inbox counts too; removing it archives the email.
function Labels({
  email,
  here,
  onLabelsChange,
  onClose,
  children,
}: {
  email: BoardEmail;
  here: string;
  onLabelsChange: (byThread: Record<string, string[]>) => void;
  onClose: () => void;
  children?: React.ReactNode; // beside the labels, at the end of their row
}) {
  const { labelNames, colorOf, reloadLabels, noteLabelUsed } = useMail();
  const [adding, setAdding] = useState(false);
  const router = useRouter();
  // Moving to another page shows the loading bar at once.
  const go = (href: string) => {
    startNavigation();
    router.push(href);
  };
  // "New label for this card": nested under the label being looked through.
  const parent = here === "INBOX" ? "" : (labelNames.get(here) ?? "");
  const [ownName, setOwnName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const nameOf = (id: string) => (id === "INBOX" ? "Inbox" : labelNames.get(id));
  // The card's labels, from all its emails.
  const onCard = cardLabelIds(email);
  const current = onCard.filter((id) => nameOf(id));

  async function run(fn: () => Promise<{ labelIds?: string[]; error?: string; label?: MailLabel }>, used?: string) {
    setBusy(true);
    setError("");
    const res = await fn();
    setBusy(false);
    if (res.error) return setError(res.error);
    if (used ?? res.label?.id) noteLabelUsed((used ?? res.label?.id)!);
    if (res.labelIds) onLabelsChange({ [email.threadId]: res.labelIds });
    reloadLabels(res.label);
  }

  // Taken off the card: off every email on it that has it, or the card would
  // still carry it (and stay on that label's board).
  async function removeLabel(id: string) {
    setBusy(true);
    setError("");
    const carrying = [{ threadId: email.threadId, labelIds: email.labelIds }, ...email.threads.filter((t) => t.threadId !== email.threadId)].filter((t) =>
      t.labelIds.includes(id),
    );
    const after: Record<string, string[]> = {};
    for (const t of carrying) {
      const res = await setEmailLabels(t.threadId, [], [id]);
      if (res.error || !res.labelIds) {
        setError(res.error ?? "Couldn't take the label off.");
        break;
      }
      after[t.threadId] = res.labelIds;
    }
    setBusy(false);
    if (Object.keys(after).length) onLabelsChange(after);
    reloadLabels();
  }

  const close = () => {
    setAdding(false);
    setOwnName(null);
  };
  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-center gap-2">
        {current.map((id) => {
          const color = colorOf(id);
          const path = nameOf(id)!.split("/").join(" › ");
          return (
            <span
              key={id}
              className="group inline-flex items-center overflow-hidden rounded-lg border-2 text-sm font-semibold text-walnut shadow-sm"
              style={{
                borderColor: color ?? "var(--color-line-strong)",
                background: color ? `color-mix(in srgb, ${color} 22%, var(--color-row))` : "var(--color-row)",
              }}
            >
              {/* To the label's board in its tab, with the card closed (its own tab stays). */}
              <Link
                href={id === "INBOX" ? "/inbox" : `/l/${encodeURIComponent(id)}`}
                onClick={(e) => {
                  if (id !== here || e.ctrlKey || e.metaKey || e.shiftKey) return;
                  e.preventDefault(); // already on that board: just back to it
                  onClose();
                }}
                className="flex items-center gap-1.5 py-1 pr-2 pl-2.5 hover:underline"
                title={`Open ${path}`}
              >
                <LabelDot color={color} className="h-2.5 w-2.5" />
                {path}
              </Link>
              {/* Quiet until wanted: a row of red crosses read as a row of deletes. */}
              <button
                disabled={busy}
                onClick={() => void removeLabel(id)}
                className="mr-1 inline-flex h-5 w-5 items-center justify-center rounded text-xs text-muted opacity-0 transition-opacity group-hover:opacity-100 hover:bg-oat hover:text-ink focus-visible:opacity-100 max-md:opacity-100"
                aria-label={id === "INBOX" ? "Archive (remove from Inbox)" : `Remove the label ${nameOf(id)}`}
                title={id === "INBOX" ? "Archive (remove from Inbox)" : "Remove this label in Gmail"}
              >
                <span className="glyph">✕</span>
              </button>
            </span>
          );
        })}
        {current.length === 0 && <span className="text-sm text-muted">No labels</span>}
        <button onClick={() => (adding ? close() : setAdding(true))} className="btn btn-add" aria-expanded={adding}>
          {adding ? "Done" : "+ Label"}
        </button>
        {children}
      </div>
      {adding && (
        <div
          className="mt-2 max-w-md"
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault(); // just the picker, not the card
            close();
          }}
        >
          <LabelPicker
            collapsed
            autoFocus
            busy={busy}
            exclude={onCard}
            placeholder="Add a label: search, browse or create"
            onPick={(l) =>
              "id" in l
                ? void run(() => setEmailLabels(email.threadId, [l.id], []), l.id)
                : void run(() =>
                    email.local
                      ? createWorkspace(l.name).then(async (made) => (made.label ? { label: made.label, ...(await setEmailLabels(email.threadId, [made.label.id], [])) } : { error: made.error }))
                      : createLabelForEmail(email.threadId, l.name),
                  )
            }
          />
      {ownName === null ? (
        <button
          onClick={() => setOwnName(email.subject.split("/").join("-").slice(0, 80))}
          className="btn btn-add mt-2"
          title="Create a new Gmail label for this card and look at it through that label"
        >
          ⇪ New label for this card
        </button>
      ) : (
        <form
          className="mt-2 flex items-center gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const name = parent ? `${parent}/${ownName}` : ownName;
            setBusy(true);
            setError("");
            // A ticket's labels are kept in the app: the label is made in Gmail, then put on the ticket.
            const res: { label?: MailLabel; labelIds?: string[]; error?: string } = email.local
              ? await createWorkspace(name).then(async (made) =>
                  made.label ? { label: made.label, ...(await setEmailLabels(email.threadId, [made.label.id], [])) } : { error: made.error },
                )
              : await createLabelForEmail(email.threadId, name);
            setBusy(false);
            if (res.error || !res.label) return setError(res.error ?? "Couldn't create the label.");
            if (res.labelIds) onLabelsChange({ [email.threadId]: res.labelIds });
            reloadLabels(res.label);
            go(`/l/${encodeURIComponent(res.label.id)}?thread=${email.threadId}`);
          }}
        >
          <span className="shrink-0 text-sm text-muted">{parent ? `${parent.split("/").join(" › ")} ›` : "New label:"}</span>
          <input
            autoFocus
            value={ownName}
            disabled={busy}
            onChange={(e) => setOwnName(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setOwnName(null)}
            className="field min-w-0 flex-1 rounded-xl px-2 py-1 text-sm"
          />
          <button disabled={busy || !ownName.trim()} className="btn-press rounded-xl btn-add px-3 py-1 text-sm font-bold disabled:opacity-50">
            Create
          </button>
          <button type="button" onClick={() => setOwnName(null)} className="btn">
            Cancel
          </button>
        </form>
      )}
        </div>
      )}
      {error && <p className="mt-1 text-sm text-red-600">{error}</p>}
    </div>
  );
}

// Links kept with the ticket. Attachments stay in the email thread below.
function Links({ email, onChange }: { email: BoardEmail; onChange: (e: BoardEmail) => void }) {
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const host = (u: string) => {
    try {
      return new URL(u).hostname.replace(/^www\./, "");
    } catch {
      return u;
    }
  };
  return (
    <Section id="links" title="Links" count={plainLinks(email).length}>
      <ul className="space-y-1">
        {plainLinks(email).map((l) => (
          <li key={l.id} className="group flex items-center gap-2 text-sm">
            <span className="text-muted">🔗</span>
            <a href={l.url} target="_blank" rel="noreferrer noopener" className="min-w-0 flex-1 truncate text-walnut hover:text-terracotta">
              {l.title || host(l.url)}
              {l.title && <span className="ml-1.5 text-xs text-muted">{host(l.url)}</span>}
            </a>
            <button
              onClick={async () => {
                onChange({ ...email, links: email.links.filter((x) => x.id !== l.id) });
                await deleteLink(l.id);
              }}
              className="btn btn-danger opacity-0 group-hover:opacity-100 max-md:opacity-100"
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      <form
        className="mt-2 flex flex-wrap gap-1.5"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!url.trim()) return;
          setError("");
          const res = await addLink(snapshot(email), url, title);
          if (!res.link) return setError(res.error ?? "Couldn't save the link.");
          onChange({ ...email, links: [...email.links.filter((l) => l.id !== res.link!.id), res.link] });
          setUrl("");
          setTitle("");
        }}
      >
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="Paste a link…"
          className="field min-w-0 flex-[2] rounded-xl px-2.5 py-1.5 text-sm"
        />
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Title (optional)"
          className="field min-w-0 flex-1 rounded-xl px-2.5 py-1.5 text-sm"
        />
        {url.trim() && <button className="btn-press rounded-xl btn-add px-3 py-1 text-sm font-bold">Add</button>}
      </form>
      {error && <p className="mt-1 text-sm text-red-600">{error}</p>}
    </Section>
  );
}

// WhatsApp messages pasted onto the card, as an email is added to it.
function PasteChat({ email, onChange }: { email: BoardEmail; onChange: (e: BoardEmail) => void }) {
  const [open, setOpen] = useState(false);
  const [chats, setChats] = useState<ChatDTO[]>([]);
  return (
    <div>
      <button
        onClick={() => {
          setOpen(true);
          void fetchChats().then(setChats, () => {});
        }}
        className="btn"
        title="Paste messages copied in WhatsApp (or load an exported chat) onto this card"
      >
        💬 Paste a chat
      </button>
      {open && (
        <ChatImport
          chats={chats}
          onDone={() => setOpen(false)}
          onClose={() => setOpen(false)}
          onCard={async (name, messages) => {
            const res = await addChatToCard(email.threadId, name, messages);
            if (res.error || !res.card) return res.error ?? "Couldn't add them.";
            onChange(res.card);
          }}
        />
      )}
    </div>
  );
}

// A note's text: click to change it (Ctrl+Enter or leaving it saves; Esc puts it back).
function NoteBody({ body, onSave }: { body: string; onSave: (body: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(body);
  if (!editing)
    return (
      <p
        onClick={() => {
          setDraft(body);
          setEditing(true);
        }}
        className="cursor-text text-sm whitespace-pre-wrap text-walnut"
        title="Click to change it"
      >
        {body}
      </p>
    );
  const done = () => {
    setEditing(false);
    if (draft.trim() && draft.trim() !== body) void onSave(draft.trim());
  };
  return (
    <textarea
      autoFocus
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={done}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.blur();
        if (e.key === "Escape") {
          setDraft(body);
          setEditing(false);
        }
      }}
      rows={Math.min(8, Math.max(2, draft.split("\n").length))}
      className="field w-full rounded-lg px-2 py-1 text-sm"
    />
  );
}

function Notes({ email, onChange }: { email: BoardEmail; onChange: (e: BoardEmail) => void }) {
  const [body, setBody] = useState("");
  return (
    <Section title="Notes">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!body.trim()) return;
          const note = await addNote(snapshot(email), body);
          onChange({ ...email, notes: [note, ...email.notes] });
          setBody("");
        }}
      >
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
          }}
          rows={2}
          placeholder="Add a note… (Ctrl+Enter to save)"
          className="w-full field rounded-xl px-2.5 py-1.5 text-sm"
        />
        {body.trim() && <button className="btn-press animate-pop mt-1 rounded-xl btn-add px-3 py-1 text-sm font-bold">Save note</button>}
      </form>
      <ul className="mt-2 space-y-2">
        {email.notes.map((n) => (
          <li
            key={n.id}
            className={`group animate-rise -rotate-[0.4deg] rounded-xl border border-note-line bg-note px-3 py-2 shadow-[0_2px_0_var(--color-note-edge),0_6px_12px_-6px_rgb(var(--shadow-tint)/0.3)] even:rotate-[0.4deg] ${n.superseded ? "opacity-50 grayscale" : ""}`}
            title={n.superseded ? "Out of date: kept for the record" : undefined}
          >
            <NoteBody
              body={n.body}
              onSave={async (body) => {
                onChange({ ...email, notes: email.notes.map((x) => (x.id === n.id ? { ...x, body } : x)) });
                await updateNote(n.id, body);
              }}
            />
            <div className="mt-1 flex items-center gap-1.5 text-xs text-muted">
              <span>
                {n.superseded && <span className="mr-1 font-semibold">Out of date ·</span>}
                {new Date(n.createdAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
              </span>
              <button
                onClick={async () => {
                  onChange({ ...email, notes: email.notes.map((x) => (x.id === n.id ? { ...x, superseded: !n.superseded } : x)) });
                  await updateNote(n.id, undefined, !n.superseded);
                }}
                className="btn ml-auto opacity-0 group-hover:opacity-100 max-md:opacity-100"
                title={n.superseded ? "It's current again" : "Mark it out of date: kept, but greyed out"}
              >
                {n.superseded ? "Current" : "Out of date"}
              </button>
              <button
                onClick={async () => {
                  onChange({ ...email, notes: email.notes.filter((x) => x.id !== n.id) });
                  await deleteNote(n.id);
                }}
                className="btn btn-danger opacity-0 group-hover:opacity-100"
              >
                Delete
              </button>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

// Instant messages split out onto the card, by chat, oldest first. Taken off,
// one goes back to its chat to sort again.
function Messages({ email, onChange }: { email: BoardEmail; onChange: (e: BoardEmail) => void }) {
  const [error, setError] = useState("");
  const chats = [...new Set(email.messages.map((m) => m.chat))];
  return (
    <div className="mt-3">
      <p className="mb-1 text-xs font-bold tracking-wide text-muted uppercase">WhatsApp · {email.messages.length}</p>
      <div className="space-y-3">
        {chats.map((chat) => (
          <div key={chat}>
            {chats.length > 1 && <p className="mb-1 text-xs font-semibold text-muted">💬 {chat}</p>}
            <ul className="space-y-1">
              {email.messages
                .filter((m) => m.chat === chat)
                .map((m) => (
                  <li key={m.id} className="group flex items-start gap-2 rounded-lg px-1 py-0.5 hover:bg-row">
                    <div className="min-w-0 flex-1 text-sm">
                      <span className="font-semibold text-walnut">{m.sender || "?"}</span>{" "}
                      <span className="text-xs text-muted">
                        {new Date(m.sentAt).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                      </span>
                      <p className="break-words whitespace-pre-wrap text-ink">{m.text}</p>
                    </div>
                    <button
                      onClick={async () => {
                        setError("");
                        const before = email;
                        onChange({ ...email, messages: email.messages.filter((x) => x.id !== m.id) });
                        const res = await removeMessageFromCard(m.id).catch(() => null);
                        if (!res) {
                          onChange(before);
                          setError("Couldn't take that off. Check your connection and try again.");
                        }
                      }}
                      className="btn btn-icon opacity-0 group-hover:opacity-100 max-md:opacity-100"
                      title="Take it off this card: it goes back to its chat to sort"
                    >
                      <span className="glyph">✕</span>
                    </button>
                  </li>
                ))}
            </ul>
          </div>
        ))}
        {error && <p className="text-xs text-bad-ink">{error}</p>}
      </div>
    </div>
  );
}

// Which list the card is in, changed from here as dragging it would: onto the
// board from Triage (or from search), or to another list. Each list's sections too.
// The list it's in, as the app's own menu: pick another to move it there.
function ListPicker({ threadId }: { threadId: string }) {
  const board = useContext(CardBoardContext);
  if (!board) return null;
  const current = board.statusOf(threadId);
  const name = board.statuses.find((x) => x.id === current)?.name;
  return (
    <KebabMenu
      label={current ? "The list it's in: pick another to move it" : "Not on the board yet: pick a list to put it in"}
      text={name ?? "Put in a list…"}
      items={[
        ...board.statuses.map((x) => ({
          label: x.name,
          checked: x.id === current,
          run: () => x.id !== current && board.moveTo(threadId, x.id),
        })),
        ...(current ? [{ label: "Back to Triage", tone: "warn" as const, hint: "Off the board, back to be sorted", run: () => board.moveTo(threadId, null) }] : []),
      ]}
    />
  );
}

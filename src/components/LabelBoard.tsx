"use client";

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCorners,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type Modifier,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS, getEventCoordinates } from "@dnd-kit/utilities";
import { splitOff, undoSplitOff } from "@/app/split";
import { decideProposal, fetchProposals, type ProposalDTO } from "@/app/proposals";
import { ProposalsButton } from "./Proposals";
import { acknowledgeCard, addThreadToCard, chaseCard, undoChase, updateBrief, rememberSenders, archiveDoneCards, unarchiveCards, restoreLastArchive, applyLaneTemplate, arrangeEmails, createLane, createWorkspace, deleteLaneTemplate, deleteTicket, deleteLane, ignoreSenders, unignoreSender, markOpened, linkCards, messagesToCard, chatToCard, addMessagesToCard, removeThreadFromCard, renameLane, setHidden, setHiddenMany, createTicket, trashCard, unlinkCards, untrashCard, reorderLanes, saveLaneCustom, saveLaneTemplate, setEmailLabels, setLaneFinished, updateTask } from "@/app/actions";
import { fetchChats, refreshEmails } from "@/lib/reads";
import type { ChatDTO, BoardEmail, LaneCustom, LaneDTO, LaneTemplateDTO, ThreadSnapshot, WorkspaceDTO } from "@/lib/types";
import { CardFace, CardBoardContext, type CardAge, type DropLine } from "./CardFace";
import { EmailPanel, UNSORTED, type CardChoice, type CardNav } from "./EmailPanel";
import { ALL, TAB_DROP, CardTabs, keptTabs, labelTab, tabLabelId, type CardTab } from "./CardTabs";
import { byCardDate, cardLabelIds, hasOwnLabel, latestThread, openInGmail, senderAddress } from "@/lib/cards";
import { senderKey } from "@/lib/senders";
import { useMail } from "./MailContext";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { requestCardFocus, type CardFocus } from "@/lib/cardFocus";
import { startNavigation } from "./NavProgress";
import { ConfirmButton, InlineEdit, KebabMenu } from "./ui";
import { ResizeHandle, useStoredWidth, widthVar } from "./Resizable";
import { ThemeIcon, useTheme } from "./ThemeContext";
import { CalendarBoard } from "./CalendarBoard";
import { BoardColumns, BoardCuts } from "./BoardColumns";
import { COL, COL_DONE, COL_DONE_BAR, COL_LABEL, fitWidth, fromId, LANE_THEMES, T } from "./laneLook";
import { COLUMNS_BY, columnsFrom } from "@/lib/boardColumns";
import { cardState, type CardState } from "@/lib/cardState";
import { NewCardForm } from "./NewCard";
import { ListView } from "./ListView";
import { burstAtCard, Bursts } from "./Celebrate";
import { DOCK_ID } from "./TriageDock";
import { tracked } from "@/lib/pendingSaves";
import { useRightOpen } from "@/lib/panels";
import { SidePanel } from "./SidePanel";
import { ChatList, ChatPanel } from "./ChatPanel";
import { ChatImport } from "./ChatImport";
import { Chevron } from "./PanelToggle";
import { useMedia, useStoredFlag, useStoredText } from "@/lib/stored";
import { FileUnder } from "./FileUnder";
import { WaitingOnDialog, type WaitingChange } from "./WaitingOn";
import { asksWho } from "@/lib/waiting";
import type { Due } from "./DuePicker";
import { CHASE_DAYS } from "@/lib/chase";
import type { ChaseLog, ChaseState } from "@/lib/chaseSave";
import { dayOf, plusDays } from "@/lib/day";
import { ME } from "@/lib/owners";
import { isFresh, remember } from "@/lib/clientCache";
import { columnMap, EMPTY_CUSTOM, isEmptyCustom, resolveLanes, sectionMap, withDescendants, type BoardLane } from "@/lib/lanes";
import { ARCHIVE_DROP, DELETE_DROP, IGNORE_DROP, fileTargetAt, setFileDrop } from "@/lib/fileDrop";
import { LabelDot } from "./LabelDot";
import { AllDot } from "./AllDot";

// A label's list fetched this recently is shown without asking Gmail again.
// When the cards on the board were last checked for new replies (any label).
const CARDS_CHECKED = "cardsChecked";


const VIEW_KEY = "mte.boardView"; // the last view picked: "lanes" (the default), "calendar" or "emails"
type BoardView = "lanes" | "calendar" | "emails";
const VIEWS: { id: BoardView; name: string }[] = [
  { id: "lanes", name: "▥ Lanes" },
  { id: "calendar", name: "▦ Calendar" },
  { id: "emails", name: "▤ Archive" },
];

const LANE = "lane:"; // droppable column ids; "lane:<id>#<row>" for one row of a column
const UNDO_MS = 8000; // how long an Undo stays offered
const VIEW_DROP = "view:lanes"; // the Lanes tab, as somewhere to drag a row from the Inbox view
const LANES_TAB_HOLD_MS = 350; // held over it this long, the lanes open under the card
const SEC = "sec:"; // droppable section ids (a status sitting in a column); "sec:<id>#<row>" within a row
const FILE = "file:"; // what the pointer is over on the sidebar, while filing by drag
// Where a dragged card would go: into a card, or beside it.
const LINK = "link:"; // the pointer is over the middle of a card: hold there a moment to link
const BEFORE = "before:";
const AFTER = "after:";
const LINK_HOLD_MS = 200;
// Cards never move out of the way while one is dragged (a line shows where it
// would go), so the one being aimed at keeps still.
const noShift = () => null;
const GENERAL = "__general"; // the row for cards with no sub-label
const STALE_DAYS = 7; // a card waiting this long for a reply is flagged
// How often cards in a status are checked for new replies. New mail is rare and
// the board can lag Gmail a little: each check costs database operations, which
// the database plan caps per month. Coming back to the tab checks at most this often too.
const REFRESH_MS = 10 * 60_000;

// A row of the board: one sub-label of the label being looked through, or on All
// one top-level label (PAL, Personal…), so a big list splits by area.
type Row = { key: string; labelId: string | null; name: string; path: string };

type Columns = { lanes: LaneDTO[]; unsorted: string[] };
const HEAD = "rowhead:"; // a row's heading bar (then lane#row): dropped there, a card gets its label
const CANCEL = "drag-cancel"; // let go here, a dragged card stays as it was
const TABS_KEY = "mte.cardTabs"; // the labels and cards left open as tabs, in this browser

const snapshotOf = (e: BoardEmail): ThreadSnapshot => ({
  threadId: e.threadId,
  subject: e.subject,
  from: e.from,
  snippet: e.snippet,
  date: e.date,
  labelIds: e.labelIds,
});

// A workflow: a first column of emails not yet in a status (the Inbox, or the
// label being looked through), then the statuses. Seen through a label (a lens),
// only that label's cards show, including its sub-labels'. A card has one status.
export function LabelBoard({
  workspace,
  initialEmails,
  initialThreadId,
  initialDraftId,
  templates: initialTemplates,
  ignoredSenders: initialIgnored,
  knownSenders: initialKnown,
  forgottenSenders,
}: {
  workspace: WorkspaceDTO;
  initialEmails: Record<string, BoardEmail>;
  initialThreadId?: string;
  initialDraftId?: string; // a draft on that card to open
  templates: LaneTemplateDTO[];
  ignoredSenders: string[];
  knownSenders: string[];
  forgottenSenders: string[];
}) {
  const { reloadLabels, labelNames, labels, noteLabelUsed, boardChanged, reloadPins, me, myName, colorOf } = useMail();
  // The newest message on a card is the user's own: they replied last.
  const fromMe = useCallback((e: BoardEmail | undefined) => !!e && !!me && senderAddress(latestThread(e).from) === me.toLowerCase(), [me]);
  const { theme: look } = useTheme();
  const lens = workspace.lens;
  const router = useRouter();
  // The label whose Gmail emails fill the first column.
  const sourceLabelId = lens?.labelId ?? workspace.labelId;
  const isInbox = sourceLabelId === "INBOX";
  const title = lens?.name ?? workspace.name;
  // Mail not in a list yet shows at the top of the first list, in its label's
  // row (unlabelled mail under No label): on All the Inbox's, on a label's
  // board that label's mail not on the board yet. Moving it is what keeps it.
  const triageLabelId = sourceLabelId;
  const triageInbox = triageLabelId === "INBOX";
  // The Gmail label whose mail fills triage.
  const listLabelId = triageLabelId;

  // Does a card belong in this view? With a lens: it carries the label or one of its sub-labels.
  const inLens = useCallback(
    (e: BoardEmail | undefined) => {
      if (!lens) return true;
      if (!e) return false;
      const prefix = `${labelNames.get(lens.labelId) ?? lens.name}/`;
      return cardLabelIds(e).some((id) => id === lens.labelId || !!labelNames.get(id)?.startsWith(prefix));
    },
    [lens, labelNames],
  );
  // The same test for bare label ids (the side panel's sent mail and recently opened).
  const inLensIds = useCallback(
    (ids: string[]) => {
      if (!lens) return true;
      const prefix = `${labelNames.get(lens.labelId) ?? lens.name}/`;
      return ids.some((id) => id === lens.labelId || !!labelNames.get(id)?.startsWith(prefix));
    },
    [lens, labelNames],
  );
  // A label with sub-labels splits each status into one row per sub-label, plus
  // "General" for cards with only the label itself.
  const rows = useMemo<Row[] | null>(() => {
    if (!lens) {
      // All: one row per top-level label (whether or not it's a label itself), then "No label".
      const tops = [...new Set(labels.map((l) => l.name.split("/")[0]))].sort((a, b) => a.localeCompare(b));
      const byName = new Map(labels.map((l) => [l.name, l.id]));
      const top = tops.map((name) => ({ key: byName.get(name) ?? `top:${name}`, labelId: byName.get(name) ?? null, name, path: name }));
      return top.length ? [...top, { key: GENERAL, labelId: null, name: "No label", path: "" }] : null;
    }
    const base = labelNames.get(lens.labelId) ?? lens.name;
    // Only the next level down; deeper labels sit in their parent's row (even a
    // parent that's only a folder in Gmail, not a label of its own).
    const byName = new Map(labels.map((l) => [l.name, l.id]));
    const kidNames = [
      ...new Set(labels.filter((l) => l.name.startsWith(`${base}/`)).map((l) => l.name.slice(base.length + 1).split("/")[0])),
    ].sort((a, b) => a.localeCompare(b));
    const kids = kidNames.map((name) => {
      const path = `${base}/${name}`;
      return { key: byName.get(path) ?? `top:${path}`, labelId: byName.get(path) ?? null, name, path };
    });
    return kids.length ? [...kids, { key: GENERAL, labelId: null, name: "General", path: base }] : null;
  }, [lens, labels, labelNames]);
  const rowOf = useCallback(
    (e: BoardEmail | undefined) => {
      if (!rows || !e) return GENERAL;
      const names = cardLabelIds(e)
        .map((id) => labelNames.get(id))
        .filter((n): n is string => !!n);
      return rows.find((r) => r.key !== GENERAL && names.some((n) => n === r.path || n.startsWith(`${r.path}/`)))?.key ?? GENERAL;
    },
    [rows, labelNames],
  );

  const [lanes, setLanes] = useState<LaneDTO[]>(workspace.lanes);
  const [emails, setEmails] = useState<Record<string, BoardEmail>>(initialEmails);
  // The statuses as this board has them: `lanes` is every status there is, `board`
  // the ones that flow down to this label, with what it and its parents change.
  const level = lens?.labelId ?? null;
  const [custom, setCustom] = useState<Record<string, LaneCustom>>(workspace.custom);
  const board = useMemo(
    () => resolveLanes(lanes, workspace.chain.map((c) => c.labelId), custom),
    [lanes, workspace.chain, custom],
  );
  const columns = useMemo(() => columnMap(lanes), [lanes]);
  const columnOf = (id: string | undefined) => (id && id !== UNSORTED ? (columns.get(id) ?? id) : id);
  // What this label's board (or one above it) changes about All's lists: a badge
  // by the title, since using a template on All leaves these alone.
  const customisedHere = useMemo(() => {
    const exists = new Set(lanes.map((l) => l.id));
    const nameOf = (id: string) => lanes.find((l) => l.id === id)?.name ?? "";
    const changes = (labelId: string) => {
      const c = custom[labelId];
      const out: string[] = [];
      for (const [id, to] of Object.entries(c?.names ?? {})) if (exists.has(id) && nameOf(id) !== to) out.push(`${nameOf(id)} renamed ${to}`);
      const hidden = Object.entries(c?.hidden ?? {}).filter(([id, h]) => h && exists.has(id));
      if (hidden.length) out.push(`hides ${hidden.map(([id]) => nameOf(id)).join(", ")}`);
      if (c?.order.some((id) => exists.has(id))) out.push("own order");
      const own = lanes.filter((l) => l.labelId === labelId && l.parentId);
      if (own.length) out.push(`own sections: ${own.map((l) => l.name).join(", ")}`);
      return out;
    };
    const chain = workspace.chain.map((c) => c.labelId);
    for (let i = chain.length - 1; i >= 0; i--) {
      const list = changes(chain[i]);
      if (list.length) return { from: i === chain.length - 1 ? null : workspace.chain[i].name.split("/").pop()!, changes: list };
    }
    return null;
  }, [lanes, custom, workspace.chain]);

  // Statuses sitting in a column are its sections (Waiting › Needs assessment).
  const sections = useMemo(() => sectionMap(lanes, board, columns), [lanes, board, columns]);
  const sectionOf = (id: string | undefined) => (id && id !== UNSORTED ? (sections.get(id) ?? id) : id);
  // Each column's sections, in the board's order.
  const sectionsIn = useCallback(
    (colId: string) => board.filter((b) => b.id !== colId && columns.get(b.id) === colId && sections.get(b.id) === b.id),
    [board, columns, sections],
  );
  const laneOfCard = useMemo(() => new Map(lanes.flatMap((l) => l.threadIds.map((t) => [t, l.id] as const))), [lanes]);
  const nameOf = useCallback((l: LaneDTO) => board.find((b) => b.id === l.id)?.name ?? l.name, [board]);
  // The board this one follows, by name.
  const aboveName = workspace.chain.length > 1 ? workspace.chain[workspace.chain.length - 2].name.split("/").join(" › ") : "All";
  const [unsorted, setUnsorted] = useState<string[]>(workspace.ticketIds);
  const [selected, setSelected] = useState<string | null>(initialThreadId ?? null);
  const [saveError, setSaveError] = useState("");
  // Changes agents proposed, waiting for the user: asked for with the board's own checks.
  const [proposals, setProposals] = useState<ProposalDTO[]>([]);
  const loadProposals = useCallback(() => void fetchProposals().then(setProposals, () => {}), []);
  useEffect(() => loadProposals(), [loadProposals]);

  // ----- instant messages (WhatsApp chats): a source like the inbox -----
  const [chats, setChats] = useState<ChatDTO[]>([]);
  const [openChatId, setOpenChatId] = useState<string | null>(null);
  const [chatCardLane, setChatCardLane] = useState<string | null>(null); // From WhatsApp on this list's +
  const [importFor, setImportFor] = useState<string | null>(null); // importing: into this chat, or "" for a new one
  const [chatNote, setChatNote] = useState("");
  const reloadChats = useCallback(() => void fetchChats().then(setChats, () => {}), []);
  useEffect(reloadChats, [reloadChats]);

  // The board updates straight away; if saving then fails, put it back and say so
  // rather than leave a change on screen that will be gone on the next visit.
  // Says whether it saved.
  const save = useCallback(async (write: () => Promise<unknown>, undo: () => void) => {
    try {
      await tracked(write());
      setSaveError("");
      boardChanged();
      return true;
    } catch (e) {
      console.error("Saving the board failed", e);
      undo();
      setSaveError("Couldn't save that change, so it has been undone. Check your connection and try again.");
      return false;
    }
  }, [boardChanged]);

  const mergeEmails = useCallback((list: BoardEmail[]) => {
    setEmails((prev) => {
      const next = { ...prev };
      for (const e of list) next[e.threadId] = e;
      return next;
    });
  }, []);

  const placed = useMemo(() => new Set(lanes.flatMap((l) => l.threadIds)), [lanes]);
  const placedRef = useRef(placed);
  const lanesRef = useRef(lanes);
  useEffect(() => {
    lanesRef.current = lanes;
  }, [lanes]);
  const emailsRef = useRef(emails);
  useEffect(() => {
    placedRef.current = placed;
    emailsRef.current = emails;
  }, [placed, emails]);

  const [view, setView] = useState<BoardView>("lanes");
  // Senders ignored earlier (listed in Settings) stay out of the Inbox column.
  // Allowed senders' Promotions/Social mail shows with Primary, not in the tray.
  // Kept here too so a choice made from the tray takes effect straight away.
  const [ignoredList, setIgnoredList] = useState(initialIgnored);
  useEffect(() => setIgnoredList(initialIgnored), [initialIgnored]);
  const ignored = useMemo(() => new Set(ignoredList), [ignoredList]);
  // Senders the user has worked on mail from (listed in Settings): their mail in the tray is flagged.
  const [knownList, setKnownList] = useState(initialKnown);
  useEffect(() => setKnownList(initialKnown), [initialKnown]);
  const known = useMemo(() => new Set(knownList), [knownList]);
  const forgotten = useMemo(() => new Set(forgottenSenders), [forgottenSenders]);
  const asked = useRef(new Set<string>()); // sent to be remembered this visit, so each is asked once
  // A finished status that just took a card: it says so for a moment.
  const [justDone, setJustDone] = useState<string | null>(null);
  useEffect(() => {
    if (!justDone) return;
    const t = setTimeout(() => setJustDone(null), 1600);
    return () => clearTimeout(t);
  }, [justDone]);
  useEffect(() => {
    try {
      const v = localStorage.getItem(VIEW_KEY);
      if (v === "calendar" || v === "lanes" || v === "emails") setView(v);
    } catch {}
  }, []);

  // New mail isn't fetched for the board: it's triaged in the Inbox (above All in
  // the sidebar). Boards show only what's on them.

  // Emails sorted into lanes may be far down the label; refresh them directly
  // so new replies show. Also fetch an email linked to directly (?thread=).
  const [refreshIds] = useState(() => [
    ...new Set([...workspace.lanes.flatMap((l) => l.threadIds), ...(initialThreadId ? [initialThreadId] : [])]),
  ]);
  // Every label shows the same workflow, so after a check moments ago (on
  // another label, say) there's no need to ask Gmail again: the timer below
  // keeps checking. A linked thread is always fetched.
  useEffect(() => {
    if (isFresh(CARDS_CHECKED, REFRESH_MS)) {
      if (initialThreadId) void refreshEmails([initialThreadId]).then((r) => mergeEmails(r.emails));
      return;
    }
    void refreshEmails(refreshIds).then((r) => {
      if (!r.error) remember(CARDS_CHECKED, true, true);
      mergeEmails(r.emails);
      reloadPins(); // the sidebar's new-reply counts catch up
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per board
  }, [refreshIds, mergeEmails, reloadPins]);
  // Then keep checking while the board is open: when the tab comes back into
  // view, and every REFRESH_MS while it's visible (never more often).
  useEffect(() => {
    let last = Date.now();
    const check = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < REFRESH_MS - 5_000) return; // (the timer can fire a moment early)
      last = Date.now();
      const ids = [...new Set(lanesRef.current.flatMap((l) => l.threadIds))];
      void refreshEmails(ids).then((r) => {
        if (!r.error) remember(CARDS_CHECKED, true, true);
        mergeEmails(r.emails);
        reloadPins();
      });
      loadProposals();
    };
    const timer = setInterval(check, REFRESH_MS);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [mergeEmails, reloadPins, loadProposals]);

  // Open a card or email, fetching it first if the board hasn't loaded it.
  const openAny = (threadId: string, focus?: CardFocus) => {
    requestCardFocus(threadId, focus);
    if (emails[threadId]) return setSelected(threadId);
    void refreshEmails([threadId]).then((r) => {
      mergeEmails(r.emails);
      if (r.emails.some((e) => e.threadId === threadId)) setSelected(threadId);
    });
  };

  const changeView = (v: BoardView) => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {}
  };

  // ----- moving emails between columns -----
  const byDate = useCallback(
    (ids: string[]) => [...ids].sort((a, b) => (emails[b]?.date ?? "").localeCompare(emails[a]?.date ?? "")),
    [emails],
  );

  const containerOf = (threadId: string, cols: Columns) =>
    cols.lanes.find((l) => l.threadIds.includes(threadId))?.id ?? (cols.unsorted.includes(threadId) ? UNSORTED : undefined);

  const targetOf = (overId: string, cols: Columns) =>
    overId.startsWith(LANE)
      ? overId.slice(LANE.length).split("#")[0]
      : overId.startsWith(SEC)
        ? overId.slice(SEC.length).split("#")[0]
        : containerOf(fromId(overId), cols);
  // Where in its column it would go: a section, or the column itself ("Other").
  const destOf = (overId: string, cols: Columns) => sectionOf(targetOf(overId, cols));

  const moveInto = (cols: Columns, threadId: string, target: string, before?: string): Columns => {
    const lanesOut = cols.lanes.map((l) => ({ ...l, threadIds: l.threadIds.filter((t) => t !== threadId) }));
    const unsortedOut = cols.unsorted.filter((t) => t !== threadId);
    if (target === UNSORTED) return { lanes: lanesOut, unsorted: byDate([...unsortedOut, threadId]) };
    return {
      unsorted: unsortedOut,
      lanes: lanesOut.map((l) => {
        if (l.id !== target) return l;
        const idx = before ? l.threadIds.indexOf(before) : -1;
        const threadIds = [...l.threadIds];
        threadIds.splice(idx < 0 ? threadIds.length : idx, 0, threadId);
        return { ...l, threadIds };
      }),
    };
  };

  const apply = (cols: Columns) => {
    setLanes(cols.lanes);
    setUnsorted(cols.unsorted);
  };

  // When something was last sorted by hand, so only that (not a reload) counts as emptying triage.
  const acted = useRef(0);

  // Save a move from one column to another (or a reorder within a lane).
  // `before` is the board as it was, restored if the save fails.
  const [waitAsk, setWaitAsk] = useState<{ id: string; moved: boolean } | null>(null); // moved: asked by a move, so it can be skipped
  const closeWaitAsk = useCallback(() => setWaitAsk(null), []);
  const persist = async (threadId: string, from: string | undefined, to: string, cols: Columns, before: Columns) => {
    if (from === to && to === UNSORTED) return false;
    acted.current = Date.now();
    if (from !== to && to !== UNSORTED) {
      const now = new Date().toISOString();
      setLanes((prev) => prev.map((l) => (l.id === to ? { ...l, since: { ...l.since, [threadId]: now } } : l)));
    }
    // A finished status marks the card done; it stays there until archived.
    const finished = from !== to && !!lanes.find((l) => l.id === to)?.finished;
    if (finished) burstAtCard(threadId);
    const affected = new Set([from, to].filter((x): x is string => !!x && x !== UNSORTED));
    const email = emailsRef.current[threadId] ?? emails[threadId];
    const ok = await save(
      () =>
        arrangeEmails(workspace.id, {
          lanes: cols.lanes.filter((l) => affected.has(l.id)).map((l) => ({ laneId: l.id, threadIds: l.threadIds })),
          unsorted: to === UNSORTED ? [threadId] : [],
          snapshots: to !== UNSORTED && email ? [snapshotOf(email)] : [],
        }),
      () => apply(before),
    );
    if (!ok) return false;
    if (to === UNSORTED && from !== UNSORTED) void backToInbox(threadId);
    // Into a waiting list with nobody named: ask who, so it isn't forgotten.
    if (!undoing.current && asksWho(lanes, from, to, emailsRef.current[threadId] ?? emails[threadId], myName)) setWaitAsk({ id: threadId, moved: true });
    // A filed card put in a status isn't filed any more.
    if (to !== UNSORTED && emails[threadId]?.hidden)
      setEmails((prev) => (prev[threadId] ? { ...prev, [threadId]: { ...prev[threadId], hidden: false } } : prev));
    if (!finished && emails[threadId]?.done)
      setEmails((prev) => (prev[threadId] ? { ...prev, [threadId]: { ...prev[threadId], done: false, doneLaneId: null } } : prev));
    if (finished)
      setEmails((prev) => (prev[threadId] ? { ...prev, [threadId]: { ...prev[threadId], done: true, doneLaneId: to } } : prev));
    return true;
  };

  // Archive a list's mail (its ⋮ menu, or one row's), with one Undo. Cards in the
  // list come off the board, counted as done (kept in Archive). New mail
  // shown at the top of the first list is archived as Gmail does it: out of the
  // Inbox and off the board, back if a newer message arrives.
  const bulkArchiving = useRef(false);
  const archiveDone = async (laneId: string, given: string[]) => {
    if (!lanes.some((l) => l.id === laneId)) return;
    const ids = given.filter((t) => lanes.some((l) => l.threadIds.includes(t)));
    const fresh = given.filter((t) => !ids.includes(t) && !!emails[t] && !emails[t].local);
    if (!ids.length && !fresh.length) return;
    acted.current = Date.now();
    // The column also holds the cards of statuses that sit in it.
    const groups = lanes.map((l) => ({ id: l.id, ids: l.threadIds.filter((t) => ids.includes(t)) })).filter((g) => g.ids.length);
    const before = lanes;
    const markDone = (done: boolean) =>
      setEmails((prev) => {
        const next = { ...prev };
        for (const t of ids) if (next[t]) next[t] = { ...next[t], done };
        return next;
      });
    const markHidden = (hidden: boolean) =>
      setEmails((prev) => {
        const next = { ...prev };
        for (const t of fresh) if (next[t]) next[t] = { ...next[t], hidden };
        return next;
      });
    setLanes((prev) => prev.map((l) => ({ ...l, threadIds: l.threadIds.filter((t) => !ids.includes(t)) })));
    markDone(true); // so it doesn't turn up in triage instead
    markHidden(true);
    if (selected && given.includes(selected)) setSelected(null);
    // Not asking Gmail for the list again until Gmail has them archived.
    bulkArchiving.current = true;
    const snaps = fresh.map((t) => snapshotOf(emails[t]));
    const ok = await save(
      () => Promise.all([...groups.map((g) => archiveDoneCards(g.id, g.ids)), fresh.length ? setHiddenMany(snaps, true) : null]),
      () => {
        setLanes(before);
        markDone(false);
        markHidden(false);
      },
    ).finally(() => (bulkArchiving.current = false));
    if (!ok) return;
    if (ids.length) setJustDone(laneId);
    const count = ids.length + fresh.length;
    setUndo({
      text: `Archived ${count} ${count === 1 ? "email" : "emails"}.`,
      run: async () => {
        setUndo(null);
        // Back where they were, at the top of each list until the next load puts them in their old places.
        setLanes((prev) =>
          prev.map((l) => {
            const g = groups.find((x) => x.id === l.id);
            return g ? { ...l, threadIds: [...g.ids, ...l.threadIds.filter((t) => !g.ids.includes(t))] } : l;
          }),
        );
        markDone(false);
        markHidden(false);
        await save(
          () => Promise.all([...groups.map((g) => unarchiveCards(g.id, g.ids)), fresh.length ? setHiddenMany(snaps, false) : null]),
          () => {
            setLanes((prev) => prev.map((l) => ({ ...l, threadIds: l.threadIds.filter((t) => !ids.includes(t)) })));
            markDone(true);
            markHidden(true);
          },
        );
      },
    });
  };

  // From a list's ⋮ menu: what its last archive took off, back on the board
  // (even after the Undo has gone). The page loads again to show them.
  const restoreArchived = async (laneId: string) => {
    const ids = lanes.filter((l) => columnOf(l.id) === laneId).map((l) => l.id);
    try {
      const n = await restoreLastArchive(ids);
      if (!n) return setSaveError("Nothing archived from this list to bring back.");
      window.location.reload();
    } catch {
      setSaveError("Couldn't bring those cards back. Check your connection and try again.");
    }
  };

  // From the email panel's lane picker.
  const undoing = useRef(false);
  const place = async (threadId: string, target: string) => {
    const cols = { lanes, unsorted };
    const from = containerOf(threadId, cols);
    if (sectionOf(from) === target) return;
    const next = moveInto(cols, threadId, target);
    apply(next);
    // Shown with its label straight away; the label is saved once its status is.
    const placed = persist(threadId, from, target, next, cols);
    await Promise.all([placed, target !== UNSORTED && labelForRow(threadId, undefined, placed)]);
  };

  // Into the Done list, from a board whose columns aren't lists. Undo puts it back in its own.
  const latestPlace = useRef(place);
  useEffect(() => {
    latestPlace.current = place;
  });
  const finish = async (threadId: string) => {
    const to = shownLanes.find((l) => l.finished)?.id;
    const from = containerOf(threadId, { lanes, unsorted });
    if (!to || !emails[threadId]) return;
    setUndo({
      text: `Moved “${emails[threadId].title}” to Done.`,
      run: () => {
        setUndo(null);
        // Back as it was: not asked who it's waiting on, as a move there would.
        undoing.current = true;
        void latestPlace.current(threadId, from ?? UNSORTED).finally(() => (undoing.current = false));
      },
    });
    await place(threadId, to);
  };

  // ----- drag and drop -----
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // On touch screens, press and hold to pick a card up; a quick swipe scrolls.
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const [overLane, setOverLane] = useState<string | null>(null);
  // What the columns are: next steps, the lists, labels or people. Mail dragged in
  // from the Archive view goes in a list, so those show for it.
  const [storedBy, setBy] = useStoredText("mte.columns", "next");
  const [only, setOnly] = useState<CardState | null>(null); // just the cards of one next step
  const [fromDock, setFromDock] = useState(false); // dragging a card out of triage
  const [listDrag, setListDrag] = useState(false); // dragging a row out of the Inbox view
  const tabTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdTab = (on: boolean) => {
    if (!on) {
      if (tabTimer.current) clearTimeout(tabTimer.current);
      tabTimer.current = null;
    } else if (!tabTimer.current) tabTimer.current = setTimeout(() => changeView("lanes"), LANES_TAB_HOLD_MS);
  };
  const [linkOver, setLinkOver] = useState<string | null>(null); // let go now and it's linked into this card
  const [dropLine, setDropLine] = useState<DropLine>(null); // let go now and it's placed here
  const armed = useRef<string | null>(null); // the same, for the drop
  const linkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [justLinked, setJustLinked] = useState<string | null>(null);
  useEffect(() => {
    if (!justLinked) return;
    const t = setTimeout(() => setJustLinked(null), 700);
    return () => clearTimeout(t);
  }, [justLinked]);
  const [overHead, setOverHead] = useState(false); // over a label's heading, to add the label
  const [overSide, setOverSide] = useState(false); // dragging it over the sidebar, to file it
  const [grabAt, setGrabAt] = useState({ x: 0, y: 0 }); // where on the card it was picked up
  const by = listDrag ? "list" : (COLUMNS_BY.find((c) => c.id === storedBy)?.id ?? "next");
  const laneWidth = useStoredWidth("mte.w.lanes", 0, 200, 720); // 0: fitted to the screen, until dragged to a width
  const snapshot = useRef<(Columns & { from?: string }) | null>(null);


  // What this view shows: only cards in the lens. Moves still work on the full lanes.
  // A column holds its own cards, then those of statuses that sit in it. One hidden
  // here stays while it still has cards.
  const shownLanes = useMemo<BoardLane[]>(
    () =>
      board
        .filter((l) => columns.get(l.id) === l.id)
        .map((l) => ({
          ...l,
          threadIds: [l, ...lanes.filter((x) => x.id !== l.id)]
            .filter((x) => columns.get(x.id) === l.id)
            .flatMap((x) => x.threadIds)
            // In the order they were put: nothing jumps to the top by itself.
            .filter((t) => inLens(emails[t])),
        }))
        .filter((l) => (l.hidden ? l.threadIds.length > 0 : true)),
    [board, lanes, columns, emails, inLens],
  );
  const inFirstColumn = useMemo(() => unsorted.filter((t) => inLens(emails[t])), [unsorted, emails, inLens]);
  // A label's first column: what's left to triage (not in a status, not filed).
  const isIgnored = useCallback(
    (e: BoardEmail | undefined) => triageInbox && !!e && !e.local && ignored.has(senderAddress(e.from)),
    [triageInbox, ignored],
  );
  const shownUnsorted = useMemo(
    () =>
      inFirstColumn
        .filter((t) => !emails[t]?.hidden && !isIgnored(emails[t]))
        .sort((a, b) => Number(!!emails[b]?.local) - Number(!!emails[a]?.local) || byCardDate(emails[a], emails[b])),
    [inFirstColumn, emails, isIgnored],
  );
  // Learn senders from what the user does with mail: put it in a status, filed it
  // or gave it a label (here or in Gmail). The server leaves out their own address.
  useEffect(() => {
    const inLane = new Set(lanes.flatMap((l) => l.threadIds));
    const fresh = new Set<string>();
    for (const e of Object.values(emails)) {
      if (e.local || !(inLane.has(e.threadId) || e.done || e.hidden || hasOwnLabel(e))) continue;
      for (const from of [e.from, ...e.threads.map((t) => t.from)]) {
        const k = senderKey(from);
        if (k && !known.has(k) && !forgotten.has(k) && !asked.current.has(k)) fresh.add(k);
      }
    }
    if (!fresh.size) return;
    fresh.forEach((k) => asked.current.add(k));
    rememberSenders([...fresh]).then(setKnownList, () => fresh.forEach((k) => asked.current.delete(k)));
  }, [emails, lanes, known, forgotten]);
  const statusOf = (threadId: string) => {
    const l = lanes.find((x) => x.threadIds.includes(threadId));
    if (!l) return undefined;
    const col = lanes.find((x) => x.id === columnOf(l.id));
    return col && col.id !== l.id ? `${nameOf(col)} › ${nameOf(l)}` : nameOf(l);
  };
  // Rows with the most cards first, so empty sub-labels sink to the bottom.
  const orderedRows = useMemo(() => {
    if (!rows) return null;
    const count = new Map(rows.map((r) => [r.key, 0]));
    for (const t of shownLanes.flatMap((l) => l.threadIds)) {
      const k = rowOf(emails[t]);
      count.set(k, (count.get(k) ?? 0) + 1);
    }
    return [...rows].sort((a, b) => (count.get(b.key) ?? 0) - (count.get(a.key) ?? 0));
  }, [rows, shownLanes, rowOf, emails]);
  // New replies anywhere on the board show in the tab title, so they're seen from other tabs.
  const allNewReplies = lanes.flatMap((l) => l.threadIds).filter((t) => emails[t]?.newReply).length;
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\) /, "");
    document.title = allNewReplies ? `(${allNewReplies}) ${base}` : base;
  }, [allNewReplies]);


  // The mail still to triage: shown under the lanes, and used by "open next".
  // What's in a status or Done has been dealt with, so it isn't listed even if
  // Gmail still has it in the inbox: dragged up, it leaves.
  // An email opened from a link (search finds old mail, from before the start
  // date or long archived) that isn't on the board shows at the top of the first
  // list, so it can be dragged into a list. Archived or deleted from there, it goes.
  const [gone, setGone] = useState<Set<string>>(new Set()); // deleted, with Undo still possible
  const pulledWasHidden = useRef<boolean | null>(null);
  const pulledEmail = initialThreadId ? emails[initialThreadId] : undefined;
  if (pulledEmail && pulledWasHidden.current === null) pulledWasHidden.current = !!pulledEmail.hidden;
  const pulledId =
    initialThreadId &&
    pulledEmail &&
    !pulledEmail.local &&
    !pulledEmail.partOf &&
    !placed.has(initialThreadId) &&
    !gone.has(initialThreadId) &&
    !isIgnored(pulledEmail) &&
    !(pulledEmail.hidden && !pulledWasHidden.current)
      ? initialThreadId
      : null;
  useEffect(() => {
    if (pulledId) setUnsorted((prev) => (prev.includes(pulledId) ? prev : [pulledId, ...prev]));
  }, [pulledId]);

  const wide = useMedia("(min-width: 768px)", true);
  // The sidebar shows its File area beside the lanes and the Inbox view: mail and
  // cards are dragged from either onto it, or onto a label.
  useEffect(() => {
    setFileDrop({ ready: view === "lanes" || view === "emails" });
    return () => setFileDrop({ ready: false });
  }, [view]);
  // A triage row is as wide as the board: while dragged it's a card under the pointer.
  const dockCardWidth = Math.min(laneWidth.width || 300, 300);
  const cardUnderPointer: Modifier = ({ activatorEvent, draggingNodeRect, transform }) => {
    // (Over the sidebar it stays where it is under the pointer, and shrinks: see the overlay.)
    const at = fromDock && activatorEvent ? getEventCoordinates(activatorEvent) : null;
    if (!at || !draggingNodeRect) return transform;
    return { ...transform, x: transform.x + at.x - draggingNodeRect.left - dockCardWidth / 2, y: transform.y + at.y - draggingNodeRect.top - 24 };
  };

  const collision: CollisionDetection = (args) => {
    const at = args.pointerCoordinates;
    // The cancel spot (and Done beside it) lies over everything else.
    for (const [sel, id] of [["[data-drag-cancel]", CANCEL], ["[data-drag-done]", COL_DONE_BAR]]) {
      const r = at && document.querySelector(sel)?.getBoundingClientRect();
      if (at && r && at.x >= r.left && at.x <= r.right && at.y >= r.top && at.y <= r.bottom) return [{ id }];
    }
    // Over the sidebar it's being filed, not put in the nearest status.
    const target = at ? fileTargetAt(at.x, at.y) : null;
    if (target !== null) return [{ id: `${FILE}${target}` }];
    // Over the side panel: onto triage, at its top, or else nowhere (the lanes
    // carry on out of sight behind it), so letting go puts it back.
    const p = args.pointerCoordinates;
    const hits = pointerWithin(args);
    const side = p && document.querySelector("[data-side-panel]")?.getBoundingClientRect();
    if (p && side && p.x >= side.left && p.x <= side.right && p.y >= side.top && p.y <= side.bottom)
      return hits.filter((h) => h.id === DOCK_ID);
    // Over the Lanes tab: held there, the lanes open.
    const tab = hits.filter((h) => String(h.id).startsWith(VIEW_DROP));
    if (tab.length) return listDrag ? tab : [];
    // On a label's tab: it gets that label.
    const labelDrop = hits.filter((h) => String(h.id).startsWith(TAB_DROP));
    if (labelDrop.length) return labelDrop;
    // On a column that isn't a list: only where dropping means something (a label, Done).
    const col = hits.filter((h) => String(h.id).startsWith(COL));
    if (col.length) return col;
    if (by !== "list") return [];
    // Over the dock: never a card scrolled out of sight behind it.
    const dock = hits.filter((h) => h.id === DOCK_ID);
    if (dock.length) return dock;
    // A heading stays on top of the cards scrolled under it.
    // Measured as it is now (it sticks as its list scrolls), and only where its list shows it.
    const inBox = (r?: DOMRect) => !!p && !!r && p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
    const head = args.droppableContainers.find((c) => {
      if (c.disabled || !String(c.id).startsWith(HEAD)) return false;
      const el = c.node.current;
      return inBox(el?.getBoundingClientRect()) && inBox(el?.closest("[data-lane-cards]")?.getBoundingClientRect());
    });
    if (head) return [{ id: head.id }];
    const cardHits = hits.filter((h) => String(h.id).startsWith(T));
    // Over itself: nothing changes.
    if (cardHits.some((h) => h.id === args.active.id)) return [{ id: args.active.id }];
    const hit = cardHits[0];
    const rect = hit && args.droppableRects.get(hit.id);
    if (p && rect) {
      const y = (p.y - rect.top) / rect.height;
      return [{ id: `${y < 0.22 ? BEFORE : y > 0.78 ? AFTER : LINK}${fromId(String(hit.id))}` }];
    }
    if (cardHits.length) return cardHits;
    // In a lane but not on a card (or between lanes, the nearest one): beside the
    // nearest card there, so the line doesn't jump as it crosses the gaps.
    const laneIds = args.droppableContainers.filter((c) => String(c.id).startsWith(LANE));
    if (!p) return closestCorners(args);
    // A section within a column (or a row) comes before the column it's in.
    const secHit = hits.find((h) => String(h.id).startsWith(SEC));
    const rowHit = hits.find((h) => String(h.id).startsWith(LANE) && String(h.id).includes("#"));
    const spot = secHit ?? rowHit ?? hits[0] ?? closestCorners({ ...args, droppableContainers: laneIds })[0];
    const box = spot && args.droppableRects.get(spot.id);
    if (!spot || !box) return spot ? [spot] : [];
    // Well above the lists (the tabs, the search): nowhere, rather than the nearest list.
    if (!hits.length && p.y < box.top - 60) return [];
    const boxed = !!(secHit || rowHit);
    const dest = sectionOf(targetOf(String(spot.id), { lanes, unsorted }));
    const inside = args.droppableContainers
      .filter((c) => String(c.id).startsWith(T) && c.id !== args.active.id && sectionOf(laneOfCard.get(fromId(String(c.id)))) === dest)
      .flatMap((c) => {
        const r = args.droppableRects.get(c.id);
        const x = r ? r.left + r.width / 2 : 0;
        return r && x > box.left && x < box.right && (!boxed || (r.top >= box.top - 1 && r.bottom <= box.bottom + 1)) ? [{ id: fromId(String(c.id)), r }] : [];
      })
      .sort((a, b) => a.r.top - b.r.top);
    const next = inside.find((c) => c.r.top + c.r.height / 2 > p.y);
    if (next) return [{ id: `${BEFORE}${next.id}` }];
    const last = inside[inside.length - 1];
    return last ? [{ id: `${AFTER}${last.id}` }] : [spot];
  };

  // Each of a card's threads' labels, from a map by thread (those not in it stay as they are).
  const setCardLabels = (threadId: string, labels: Map<string, string[]>) =>
    setEmails((prev) => {
      const cur = prev[threadId];
      if (!cur) return prev;
      return {
        ...prev,
        [threadId]: {
          ...cur,
          labelIds: labels.get(cur.threadId) ?? cur.labelIds,
          threads: cur.threads.map((t) => ({ ...t, labelIds: labels.get(t.threadId) ?? t.labelIds })),
        },
      };
    });

  // Whether a label (or one under it) would be new to the card: then its headings take it.
  const lacksLabel = (e: BoardEmail, labelId: string) => {
    const name = labelNames.get(labelId);
    return !!name && !cardLabelIds(e).some((l) => l === labelId || labelNames.get(l)?.startsWith(`${name}/`));
  };

  // Dropped on a row's heading, a card gets that label as well. And put in a list on
  // a label's board, a card from outside the label (mail with no label yet, dragged
  // in from the Inbox view) gets the label, so it stays on this board.
  // Nothing else: dropping only ever adds, never swaps or takes off a label.
  // `placed`: the save of its list. Gmail's labels are written after it, or that
  // save (which carries the card's labels as they were) could land last and put
  // the old ones back.
  async function labelForRow(threadId: string, _rowKey: string | undefined, placed: Promise<boolean>, give?: string) {
    const e = emails[threadId];
    // give: the label of the row it was dropped in.
    if (!e || (!give && (!lens || inLens(e)))) return;
    const add = give ?? lens!.labelId;
    const was = new Map(e.threads.map((t) => [t.threadId, t.labelIds]));
    was.set(e.threadId, e.labelIds);
    // Shown with the label straight away, or it would drop out of sight until Gmail answers.
    setCardLabels(threadId, new Map([...was].map(([t, ids]) => [t, [...ids.filter((x) => x !== "INBOX"), add]])));
    if (!(await placed)) return setCardLabels(threadId, was);
    const updated = new Map<string, string[]>();
    for (const [t] of was) {
      const res = await setEmailLabels(t, [add], []);
      if (res.error || !res.labelIds) {
        setSaveError(res.error ?? "Couldn't add the label.");
        break;
      }
      updated.set(t, res.labelIds);
    }
    setCardLabels(threadId, new Map([...was].map(([t, ids]) => [t, updated.get(t) ?? ids])));
    if (!give || !updated.size) return;
    // Easy to do by accident while moving a card, so it can be taken back.
    setUndo({
      text: `Added ${(labelNames.get(add) ?? "the label").split("/").join(" › ")} to “${e.title}”.`,
      run: async () => {
        setUndo(null);
        const back = new Map<string, string[]>();
        for (const [t] of updated) {
          if (was.get(t)?.includes(add)) continue;
          const res = await setEmailLabels(t, [], [add]);
          if (res.error || !res.labelIds) return setSaveError(res.error ?? "Couldn't take the label off.");
          back.set(t, res.labelIds);
        }
        setCardLabels(threadId, back);
      },
    });
    boardChanged();
  }

  // Taken back to triage: it's still to sort, so it goes back in Gmail's inbox
  // (labelling or filing it took it out). Its own thread, as unfiling does.
  // Mail the user started stays out: triage shows it from Sent.
  async function backToInbox(threadId: string) {
    const e = emailsRef.current[threadId] ?? emails[threadId];
    if (!e || e.local || e.labelIds.includes("INBOX")) return;
    const was = e.labelIds;
    setCardLabels(threadId, new Map([[threadId, [...was, "INBOX"]]]));
    const res = await setEmailLabels(threadId, ["INBOX"], []).catch(() => null);
    if (res?.labelIds) return setCardLabels(threadId, new Map([[threadId, res.labelIds]]));
    setCardLabels(threadId, new Map([[threadId, was]]));
    setSaveError(res?.error ?? "It's out of its status, but couldn't go back in Gmail's inbox, so triage may not show it. Check your connection and try again.");
  }

  function onDragStart({ active }: DragStartEvent) {
    setOverHead(false);
    const id = fromId(String(active.id));
    setActiveId(id);
    const from = lanes.find((l) => l.threadIds.includes(id))?.id ?? UNSORTED;
    setFromDock(from === UNSORTED);
    setListDrag(view === "emails");
    setFileDrop({ dragging: true });
    snapshot.current = { lanes, unsorted, from };
  }

  // Where on the sidebar it would be filed: a target, "" for nowhere in particular, null if not over it.
  const fileTargetOf = (collisions: DragOverEvent["collisions"]) => {
    const id = String(collisions?.[0]?.id ?? "");
    return id.startsWith(FILE) ? id.slice(FILE.length) : null;
  };

  // Into or beside which card it would go.
  const spotOf = (collisions: DragOverEvent["collisions"]) => {
    const id = String(collisions?.[0]?.id ?? "");
    for (const kind of [LINK, BEFORE, AFTER]) if (id.startsWith(kind)) return { kind, id: id.slice(kind.length) };
    return null;
  };
  // Over the middle of a card: linked once it's been held there long enough.
  const armLink = (threadId: string | null) => {
    if (linkTimer.current) clearTimeout(linkTimer.current);
    linkTimer.current = null;
    armed.current = null;
    setLinkOver(null);
    if (!threadId) return;
    linkTimer.current = setTimeout(() => {
      armed.current = threadId;
      setLinkOver(threadId);
    }, LINK_HOLD_MS);
  };

  // Nothing moves until it's let go: this only shows where it would go.
  function onDragOver({ over, collisions, active, activatorEvent }: DragOverEvent) {
    // The point it shrinks towards over the sidebar: where the pointer holds it.
    // (Measured here: the card's rect isn't known yet when the drag starts.)
    const at = getEventCoordinates(activatorEvent);
    const rect = active.rect.current.initial;
    if (fromDock) setGrabAt({ x: dockCardWidth / 2, y: 24 });
    else if (at && rect) setGrabAt({ x: at.x - rect.left, y: at.y - rect.top });
    holdTab(listDrag && String(over?.id ?? "").startsWith(VIEW_DROP) && view !== "lanes");
    const spot = spotOf(collisions);
    armLink(spot?.kind === LINK ? spot.id : null);
    setDropLine(spot && spot.kind !== LINK ? { id: spot.id, after: spot.kind === AFTER } : null);
    const filing = fileTargetOf(collisions);
    setFileDrop({ over: filing || null });
    const onTab = String(over?.id ?? "").startsWith(TAB_DROP);
    const onHead = String(over?.id ?? "").startsWith(HEAD);
    setOverHead(onHead);
    const onCancel = over?.id === CANCEL;
    const onCol = String(over?.id ?? "").startsWith(COL);
    setOverSide(filing !== null || onTab || onHead || onCancel || over?.id === COL_DONE_BAR); // small, so what it's over shows
    const cols = { lanes, unsorted };
    const target = spot ? columnOf(containerOf(spot.id, cols)) : over && !onTab && !onCancel && !onCol ? columnOf(targetOf(String(over.id).replace(HEAD, LANE), cols)) : undefined;
    setOverLane(target && target !== UNSORTED ? target : null);
  }

  async function onDragEnd({ active, over, collisions }: DragEndEvent) {
    const snap = snapshot.current;
    snapshot.current = null;
    setActiveId(null);
    setOverLane(null);
    setFromDock(false);
    setListDrag(false);
    holdTab(false);
    setFileDrop({ dragging: false, over: null });
    setOverSide(false);
    if (over?.id === CANCEL) {
      if (snap) apply(snap);
      armLink(null);
      setDropLine(null);
      return;
    }
    const id = fromId(String(active.id));
    // Let go on the Lanes tab itself: into the first status, and the lanes open.
    if (listDrag && String(over?.id ?? "").startsWith(VIEW_DROP)) {
      if (snap) apply(snap);
      changeView("lanes");
      armLink(null);
      setDropLine(null);
      if (shownLanes[0] && snap?.from !== shownLanes[0].id) await place(id, shownLanes[0].id);
      return;
    }
    // On a label's tab: the label goes on, and the card stays where it was.
    if (String(over?.id ?? "").startsWith(TAB_DROP)) {
      if (snap) apply(snap);
      armLink(null);
      setDropLine(null);
      const labelId = String(over!.id).slice(TAB_DROP.length);
      if (emails[id] && !cardLabelIds(emails[id]).includes(labelId)) await labelForRow(id, undefined, Promise.resolve(true), labelId);
      return;
    }
    // On a label's column it gets that label, and stays in its list; on Done it goes in the Done list.
    if (String(over?.id ?? "").startsWith(COL)) {
      if (snap) apply(snap);
      armLink(null);
      setDropLine(null);
      if (over!.id === COL_DONE || over!.id === COL_DONE_BAR) return void (await finish(id));
      const labelId = String(over!.id).slice(COL_LABEL.length);
      if (emails[id] && lacksLabel(emails[id], labelId)) await labelForRow(id, undefined, Promise.resolve(true), labelId);
      return;
    }
    const spot = spotOf(collisions);
    const linking = spot?.kind === LINK && armed.current === spot.id;
    armLink(null);
    setDropLine(null);
    if (spot && linking && snap) return void link(id, spot.id, snap);
    const filing = fileTargetOf(collisions);
    if (filing !== null) {
      if (snap) apply(snap);
      if (filing === DELETE_DROP) await dropDelete(id);
      else if (filing === IGNORE_DROP) await ignoreSender(id);
      // Archived as filing does: out of Gmail's Inbox and off the board, any mail, labelled or not.
      else if (filing === ARCHIVE_DROP) {
        // Only labelled things are archived from here: one with no label is asked for one first.
        if (emails[id] && !hasOwnLabel(emails[id])) {
          setAskArchive(true);
          setFileAsk([id]);
        } else await fileNow(id, true);
      }
      else if (filing) await fileInto(id, filing);
      return;
    }
    const cols = { lanes, unsorted };
    // Let go over the middle of a card before it was held long enough: placed above it.
    const onHead = String(over?.id ?? "").startsWith(HEAD);
    const overId = spot ? `${T}${spot.id}` : over ? String(over.id).replace(HEAD, LANE) : undefined;
    // The section it goes in (or the column itself), and the column that's in.
    const dest = overId ? destOf(overId, cols) : undefined;
    const target = columnOf(dest);
    if (!snap || !target || !dest || !overId) {
      if (snap) apply(snap);
      return;
    }
    // Put back in triage where it came from: as it was.
    if (target === UNSORTED && snap.from === UNSORTED) {
      apply(snap);
      return;
    }
    let next = cols;
    if (target === UNSORTED) next = moveInto(cols, id, UNSORTED);
    else {
      const anchor = overId.startsWith(T) ? fromId(overId) : undefined;
      const anchorLane = cols.lanes.find((l) => !!anchor && l.threadIds.includes(anchor));
      const lane = cols.lanes.find((l) => l.threadIds.includes(id));
      // The card it goes in front of (none: the end).
      const before = () => {
        if (!anchor || spot?.kind !== AFTER) return anchor;
        const ids = anchorLane?.threadIds.filter((t) => t !== id) ?? [];
        return ids[ids.indexOf(anchor) + 1];
      };
      if (sectionOf(lane?.id) !== dest) next = moveInto(cols, id, dest, anchorLane?.id === dest ? before() : undefined);
      else if (lane && anchor && anchor !== id && anchorLane?.id === lane.id) {
        if (spot) next = moveInto(cols, id, lane.id, before());
        else {
          const threadIds = arrayMove(lane.threadIds, lane.threadIds.indexOf(id), lane.threadIds.indexOf(anchor));
          next = { ...cols, lanes: cols.lanes.map((l) => (l.id === lane.id ? { ...l, threadIds } : l)) };
        }
      }
    }
    apply(next);
    // Which row it was dropped in: the row itself, or the row of the card it landed on.
    const row = rows && target !== UNSORTED ? (overId.startsWith(LANE) || overId.startsWith(SEC) ? overId.split("#")[1] : rowOf(emails[fromId(overId)])) : undefined;
    const placed = persist(id, snap.from, containerOf(id, next) ?? target, next, snap);
    // Dropped on the heading of a label it doesn't have (or have one under): it
    // gets it. Lower down in the row only moves it.
    const under = onHead && row?.startsWith("Label_") ? labelNames.get(row) : undefined;
    const giveRow = under && emails[id] && lacksLabel(emails[id], row!) ? row : undefined;
    // On All, a card with no label moved into a list (out of Triage, or to another
    // list) is asked for one: that's what sorts it. Cancelling leaves it unlabelled.
    // Dropped on a label's heading, it has that label already: the picker still
    // opens, showing it, to change or add to.
    if (!lens && target !== UNSORTED && emails[id] && !hasOwnLabel(emails[id]) && !labelAsk && !fileAsk) {
      // Dropped on a label's row: that label first; on a folder's row: browsing starts in it.
      setLabelHint(row?.startsWith("Label_") ? { suggest: [row] } : row?.startsWith("top:") ? { level: row.slice(4) } : null);
      setLabelAsk([id]);
    }
    await Promise.all([placed, target !== UNSORTED && labelForRow(id, row, placed, giveRow)]);
  }

  // ----- lanes -----
  const [newLane, setNewLane] = useState("");
  const [newIn, setNewIn] = useState(""); // the status a new one on a label sits in
  const [templates, setTemplates] = useState(initialTemplates);

  // Change what this label does with the statuses it inherits.
  const editCustom = async (change: (c: LaneCustom) => LaneCustom) => {
    if (!level) return;
    const before = custom[level];
    const put = (c: LaneCustom | undefined) =>
      setCustom((prev) => {
        const next = { ...prev };
        if (c) next[level] = c;
        else delete next[level];
        return next;
      });
    const next = change(before ?? EMPTY_CUSTOM);
    put(next);
    await save(() => saveLaneCustom(workspace.id, level, next), () => put(before));
  };
  const without = <V,>(o: Record<string, V>, id: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== id));
  // Its own, or All's on All: changed for real. Inherited: changed for this label and its sub-labels.
  const isOwn = (l: LaneDTO) => l.labelId === level;

  // A section of a column: a status sitting in it (Waiting › Needs assessment).
  // Added on All it's everywhere; added on a label, there and on its sub-labels.
  async function addSection(colId: string, name: string) {
    if (!name.trim()) return;
    await save(
      async () => {
        const lane = await createLane(workspace.id, name, { labelId: level, parentId: colId });
        setLanes((prev) => [...prev, lane]);
      },
      () => {},
    );
  }

  async function renameHere(lane: BoardLane, name: string) {
    if (!isOwn(lane))
      return editCustom((c) => ({
        ...c,
        names: !name.trim() || name.trim() === lane.inheritedName ? without(c.names, lane.id) : { ...c.names, [lane.id]: name.trim() },
      }));
    const rename = (to: string) => setLanes((prev) => prev.map((l) => (l.id === lane.id ? { ...l, name: to } : l)));
    rename(name);
    await save(() => renameLane(lane.id, name), () => rename(lane.name));
  }

  const setHiddenHere = (id: string, hide: boolean) =>
    editCustom((c) => {
      const above = resolveLanes(lanes, workspace.chain.slice(0, -1).map((x) => x.labelId), custom).find((l) => l.id === id)?.hidden ?? false;
      return { ...c, hidden: above === hide ? without(c.hidden, id) : { ...c.hidden, [id]: hide } };
    });

  async function moveLane(id: string, dir: -1 | 1) {
    const shown = shownLanes.map((l) => l.id);
    const other = shown[shown.indexOf(id) + dir];
    if (!other) return;
    const swapped = board.map((l) => (l.id === id ? other : l.id === other ? id : l.id));
    if (level) return editCustom((c) => ({ ...c, order: swapped }));
    const before = lanes;
    setLanes([...swapped.map((x) => lanes.find((l) => l.id === x)!), ...lanes.filter((l) => !swapped.includes(l.id))]);
    await save(() => reorderLanes(workspace.id, swapped), () => setLanes(before));
  }

  async function removeLane(lane: LaneDTO) {
    if (!isOwn(lane)) return setHiddenHere(lane.id, true);
    const before = { lanes, unsorted };
    const own = lanes.find((l) => l.id === lane.id)?.threadIds ?? [];
    if (lane.parentId) {
      // A label's own: its cards stay in the status it sat in.
      setLanes((prev) =>
        prev
          .filter((l) => l.id !== lane.id)
          .map((l) => ({
            ...l,
            parentId: l.parentId === lane.id ? lane.parentId : l.parentId,
            threadIds: l.id === lane.parentId ? [...l.threadIds, ...own] : l.threadIds,
          })),
      );
    } else {
      // All's: its emails go back to unsorted, with those of any statuses in it.
      const gone = withDescendants(lanes, lane.id);
      const back = lanes.filter((l) => gone.has(l.id)).flatMap((l) => l.threadIds);
      setLanes((prev) => prev.filter((l) => !gone.has(l.id)));
      setUnsorted((prev) => byDate([...prev, ...back]));
    }
    await save(() => deleteLane(lane.id), () => apply(before));
  }

  // ----- cards holding several emails -----
  // Cards in a status, for "Add to another card".
  const cardChoices = useMemo<CardChoice[]>(
    () =>
      lanes.flatMap((l) =>
        l.threadIds
          .map((t) => emails[t])
          .filter((e): e is BoardEmail => !!e)
          .map((e) => ({
            threadId: e.threadId,
            title: e.title,
            status: nameOf(l),
            labelIds: cardLabelIds(e),
            senders: e.threads.map((t) => senderAddress(t.from)),
          })),
      ),
    [lanes, emails, nameOf],
  );

  // An email (or card) went into `card`: it leaves the columns. If the card had
  // no status, it takes the email's.
  const absorb = (card: BoardEmail, childId: string) => {
    const childLane = lanes.find((l) => l.threadIds.includes(childId));
    const cardPlaced = lanes.some((l) => l.threadIds.includes(card.threadId));
    mergeEmails([card]);
    setLanes((prev) =>
      prev.map((l) => ({
        ...l,
        threadIds:
          childLane && !cardPlaced ? l.threadIds.map((x) => (x === childId ? card.threadId : x)) : l.threadIds.filter((x) => x !== childId),
      })),
    );
    setUnsorted((prev) => prev.filter((x) => x !== childId && !(childLane && !cardPlaced && x === card.threadId)));
  };

  const addToCard = async (child: BoardEmail, cardThreadId: string) => {
    const res = await addThreadToCard(cardThreadId, snapshotOf(child));
    if (res.error || !res.card) return res.error ?? "Couldn't add it to that card.";
    absorb(res.card, child.threadId);
    return undefined;
  };

  // One card dropped onto another: it disappears into it, with Undo.
  async function link(childId: string, cardId: string, snap: Columns & { from?: string }) {
    const child = emails[childId];
    const card = emails[cardId];
    if (!child || !card) return apply(snap);
    const drop = (ids: string[]) => ids.filter((t) => t !== childId);
    // A card has one status: its own, or (as the server does) the dropped one's if
    // it had none, in the dropped one's place. So a ticket in Active dropped onto
    // new mail in Triage takes that mail into Active with it.
    const childLane = snap.lanes.find((l) => l.threadIds.includes(childId));
    const gives = !!childLane && !snap.lanes.some((l) => l.threadIds.includes(cardId));
    const linked = (cols: Columns): Columns => ({
      lanes: cols.lanes.map((l) =>
        gives && l.id === childLane!.id
          ? { ...l, threadIds: l.threadIds.map((t) => (t === childId ? cardId : t)), since: { ...l.since, [cardId]: l.since[childId] ?? new Date().toISOString() } }
          : { ...l, threadIds: drop(l.threadIds) },
      ),
      unsorted: drop(cols.unsorted).filter((t) => !gives || t !== cardId),
    });
    apply(linked(snap));
    setEmails((prev) => ({ ...prev, [childId]: { ...child, partOf: cardId } }));
    setJustLinked(cardId);
    acted.current = Date.now();
    const restore = () => {
      apply(snap);
      setEmails((prev) => ({ ...prev, [childId]: child }));
    };
    const res = await tracked(linkCards(cardId, snapshotOf(child))).catch(() => null);
    if (!res?.card || !res.undo) {
      restore();
      return setSaveError(res?.error ?? "Couldn't link those cards, so it has been undone. Check your connection and try again.");
    }
    setSaveError("");
    mergeEmails([res.card]);
    // The server kept the card's own status after all (it has one on another board).
    if (gives && !res.undo.gavePlacement) {
      setLanes((prev) => prev.map((l) => ({ ...l, threadIds: l.threadIds.filter((t) => t !== cardId) })));
      setUnsorted((prev) => (prev.includes(cardId) ? prev : byDate([...prev, cardId])));
    }
    if (selected === childId) setSelected(cardId);
    const token = res.undo;
    const laneId = snap.from;
    const at = snap.lanes.find((l) => l.id === laneId)?.threadIds.indexOf(childId) ?? -1;
    setUndo({
      text: `Linked “${child.title}” into “${card.title}”.`,
      run: async () => {
        setUndo(null);
        const back = await unlinkCards(token).catch(() => null);
        if (!back?.card || !back.child) return setSaveError(back?.error ?? "Couldn't undo that. Check your connection and try again.");
        mergeEmails([back.card, back.child]);
        // The status it gave the card goes back with it: the card returns to Triage.
        if (token.gavePlacement) {
          setLanes((prev) => prev.map((l) => ({ ...l, threadIds: l.threadIds.filter((t) => t !== cardId) })));
          setUnsorted((prev) => (prev.includes(cardId) ? prev : byDate([...prev, cardId])));
        }
        if (at >= 0)
          setLanes((prev) =>
            prev.map((l) => (l.id === laneId ? { ...l, threadIds: [...drop(l.threadIds).slice(0, at), childId, ...drop(l.threadIds).slice(at)] } : l)),
          );
        else setUnsorted((prev) => byDate([...drop(prev), childId]));
      },
    });
  }

  // Tick a next action straight from the card.
  const toggleTask = useCallback(
    (cardId: string, taskId: string, done: boolean) => {
      const set = (v: boolean) =>
        setEmails((prev) => {
          const e = prev[cardId];
          if (!e) return prev;
          const task = e.tasks.find((t) => t.id === taskId);
          // Show the tick in the card's Latest straight away (and take it back on undo).
          const activity =
            v && task
              ? [{ kind: "taskDone", detail: task.title, at: new Date().toISOString() }, ...e.activity]
              : e.activity.filter((a, i) => !(i === 0 && a.kind === "taskDone" && a.detail === task?.title));
          return { ...prev, [cardId]: { ...e, activity, tasks: e.tasks.map((t) => (t.id === taskId ? { ...t, done: v } : t)) } };
        });
      set(done);
      void save(() => updateTask(taskId, { done }), () => set(!done));
    },
    [save],
  );

  // From Today's Chase: they've been chased, put off to a day, or have replied.
  const chase = async (card: BoardEmail, log: ChaseLog) => {
    const id = card.threadId;
    const { waitingOn, waitingSince, waitingUntil, chasedAt, chaseAt } = card.brief;
    const before: ChaseState = { waitingOn, waitingSince, waitingUntil, chasedAt: chasedAt ?? null, chaseAt: chaseAt ?? null };
    const set = (s: ChaseState) => setEmails((prev) => ({ ...prev, [id]: { ...(prev[id] ?? card), brief: { ...(prev[id] ?? card).brief, ...s } } }));
    const today = dayOf(new Date());
    const again = log.askAgain ?? plusDays(today, CHASE_DAYS);
    const after: ChaseState =
      log.outcome === "replied"
        ? { waitingOn: ME, waitingSince: today, waitingUntil: null, chasedAt: today, chaseAt: again }
        : { ...before, chaseAt: again, ...(log.outcome === "chased" ? { chasedAt: today } : {}) };
    set(after);
    if (!(await save(() => chaseCard(id, { ...log, askAgain: again }), () => set(before)))) return;
    const day = new Date(`${again}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
    setUndo({
      text: log.outcome === "replied" ? "The card is waiting on you now." : `${log.outcome === "chased" ? "Chased. " : ""}Ask again ${day}.`,
      run: () => {
        setUndo(null);
        set(before);
        void save(() => undoChase(id, before), () => set(after));
      },
    });
  };

  // Who a card is waiting on, from the dialog.
  const saveWaiting = async (id: string, c: WaitingChange): Promise<boolean> => {
    try {
      const b = await tracked(updateBrief(id, c));
      setEmails((prev) =>
        prev[id]
          ? { ...prev, [id]: { ...prev[id], brief: { ...prev[id].brief, waitingOn: b.waitingOn, waitingSince: b.waitingSince, waitingUntil: b.waitingUntil, chasedAt: b.chasedAt, chaseAt: b.chaseAt, updatedAt: b.updatedAt, updatedBy: b.updatedBy } } }
          : prev,
      );
      return true;
    } catch (e) {
      console.error("Saving who it's waiting on failed", e);
      return false;
    }
  };

  // A new card with no email, from the "+" in each view: in a list (Lanes; from
  // the Calendar, the first list on the left) or filed as information (File).
  const newCard = async (
    title: string,
    opts: { laneId?: string; dueDate?: string | null; dueTime?: boolean; filed?: boolean; task?: boolean } = {},
  ) => {
    const card = await createTicket(workspace.id, title, lens?.labelId, opts);
    mergeEmails([card]);
    if (opts.laneId && card.done) setJustDone(opts.laneId);
    else if (opts.laneId) {
      const now = new Date().toISOString();
      setLanes((prev) =>
        prev.map((l) => (l.id === opts.laneId ? { ...l, threadIds: [...l.threadIds, card.threadId], since: { ...l.since, [card.threadId]: now } } : l)),
      );
    } else setUnsorted((prev) => [card.threadId, ...prev]);
    return card;
  };

  // Move a next action's due date from the calendar.
  const reschedule = (cardId: string, taskId: string, due: Due) => {
    const before = emails[cardId]?.tasks.find((t) => t.id === taskId);
    if (!before) return;
    const set = (d: Due) =>
      setEmails((prev) => {
        const e = prev[cardId];
        return e ? { ...prev, [cardId]: { ...e, tasks: e.tasks.map((t) => (t.id === taskId ? { ...t, ...d } : t)) } } : prev;
      });
    set(due);
    void save(() => updateTask(taskId, due), () => set({ dueDate: before.dueDate, dueTime: before.dueTime }));
  };

  // A next action renamed from the calendar.
  const renameTask = (cardId: string, taskId: string, title: string) => {
    const before = emails[cardId]?.tasks.find((x) => x.id === taskId);
    if (!before) return;
    const set = (v: string) =>
      setEmails((prev) => {
        const e = prev[cardId];
        return e ? { ...prev, [cardId]: { ...e, tasks: e.tasks.map((x) => (x.id === taskId ? { ...x, title: v } : x)) } } : prev;
      });
    set(title);
    void save(() => updateTask(taskId, { title }), () => set(before.title));
  };

  // How long a card has been in its status; a week waiting for a reply is flagged.
  const ageOf = useCallback(
    (threadId: string): CardAge | null => {
      const lane = lanes.find((l) => l.threadIds.includes(threadId));
      const since = lane?.since[threadId];
      if (!lane || lane.finished || !since) return null;
      const days = Math.floor((Date.now() - Date.parse(since)) / 86_400_000);
      if (days < 1) return null;
      return { text: `${days} day${days === 1 ? "" : "s"} in ${nameOf(lane)}`, stale: days >= STALE_DAYS && fromMe(emails[threadId]), since };
    },
    [lanes, nameOf, emails, fromMe],
  );
  // A double-click: straight to the email in Gmail, where most of the work is
  // done. The first click opened the card here; that closes again.
  const openGmail = (threadId: string) => {
    const e = emails[threadId];
    if (e && openInGmail(e)) setSelected((cur) => (cur === threadId ? null : cur));
  };

  // Approve (the change is made now) or reject a proposed change. A move, archive
  // or link reshapes the board, so it's reloaded; anything else refreshes the card.
  const decide = (p: ProposalDTO, approve: boolean) => {
    setProposals((prev) => prev.filter((x) => x.id !== p.id));
    void decideProposal(p.id, approve).then(
      (res) => {
        if (res.error) {
          setSaveError(`Couldn't make that change: ${res.error}`);
          loadProposals();
          return;
        }
        if (res.status === "approved" && ["move", "archive", "link", "split", "group"].includes(p.action)) window.location.reload();
        else if (res.status === "approved") void refreshEmails([p.cardId]).then((r) => mergeEmails(r.emails));
      },
      () => {
        setSaveError("Couldn't reach the server. Try again.");
        loadProposals();
      },
    );
  };

  // A group proposed together, all at once: one after another, then the board catches up once.
  const decideAll = (ps: ProposalDTO[], approve: boolean) => {
    const ids = new Set(ps.map((p) => p.id));
    setProposals((prev) => prev.filter((x) => !ids.has(x.id)));
    void (async () => {
      const failed: string[] = [];
      for (const p of ps) {
        const res = await decideProposal(p.id, approve).catch(() => ({ error: "Couldn't reach the server." }) as { error: string; status?: string });
        if (res.error) failed.push(`${p.summary}: ${res.error}`);
      }
      if (failed.length) {
        setSaveError(`Couldn't make ${failed.length === 1 ? "one change" : `${failed.length} changes`}: ${failed.join("; ")}`);
        loadProposals();
      }
      if (approve && ps.some((p) => ["move", "archive", "link", "split", "group"].includes(p.action))) window.location.reload();
      else if (approve) void refreshEmails([...new Set(ps.map((p) => p.cardId))]).then((r) => mergeEmails(r.emails));
    })();
  };

  // "Got it": its new reply or New mark has been dealt with, without moving it.
  const acknowledge = (cardId: string) => {
    setEmails((prev) => {
      const e = prev[cardId];
      if (!e) return prev;
      const threads = e.threads.map((t) => ({ ...t, newReply: false }));
      return { ...prev, [cardId]: { ...e, threads, newReply: false, fresh: false } };
    });
    void acknowledgeCard(cardId).then(reloadPins, () => {});
  };
  const cardBoard = {
    toggleTask,
    ageOf,
    askWaiting: (id: string) => setWaitAsk({ id, moved: false }),
    linkOver,
    dropLine,
    justLinked,
    // In a status that isn't on show as a section here: say which.
    subStatus: (threadId: string) => {
      const l = lanes.find((x) => x.threadIds.includes(threadId));
      return l && columnOf(l.id) !== l.id && sectionOf(l.id) !== l.id ? nameOf(l) : null;
    },
    statuses: shownLanes.flatMap((l) => [{ id: l.id, name: l.name }, ...sectionsIn(l.id).map((x) => ({ id: x.id, name: `${l.name} › ${x.name}` }))]),
    statusOf: (threadId: string) => sectionOf(lanes.find((l) => l.threadIds.includes(threadId))?.id) ?? null,
    moveTo: (threadId: string, statusId: string | null) => void place(threadId, statusId ?? UNSORTED),
    label: (threadId: string) => setLabelAsk([threadId]),
    remove: (threadId: string) => void trash(threadId),
    gmail: (threadId: string) => openGmail(threadId),
    acknowledge,
    proposalsFor: (threadId: string) => proposals.filter((p) => p.cardId === threadId).length,
  };


  // Delete: the card's emails go to Gmail's Trash and the card leaves the board.
  // Undo (for a few seconds) brings them back to the first column.
  const [undo, setUndo] = useState<{ text: string; run: () => void } | null>(null);
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), UNDO_MS);
    return () => clearTimeout(t);
  }, [undo]);

  // Says whether it went to Trash.
  const markGone = (id: string, isGone: boolean) =>
    setGone((prev) => {
      const next = new Set(prev);
      if (isGone) next.add(id);
      else next.delete(id);
      return next;
    });
  const trash = async (threadId: string): Promise<boolean> => {
    const e = emailsRef.current[threadId] ?? emails[threadId];
    const ids = (e?.threads ?? []).map((t) => t.threadId).filter((t) => !t.startsWith("local:"));
    if (!e || ids.length === 0) return false;
    acted.current = Date.now();
    if (selected === threadId) setSelected(null); // closed; nothing else opens by itself
    const before = { lanes, unsorted };
    markGone(threadId, true);
    const restore = () => {
      markGone(threadId, false);
      apply({ lanes: before.lanes, unsorted: before.unsorted });
    };
    apply({ lanes: lanes.map((l) => ({ ...l, threadIds: l.threadIds.filter((x) => x !== threadId) })), unsorted: unsorted.filter((x) => x !== threadId) });
    const res = await trashCard(ids);
    if (res.error) {
      restore();
      setSaveError(res.error);
      return false;
    }
    setUndo({
      text: `Moved “${e.title}” to Trash.`,
      run: async () => {
        setUndo(null);
        const back = await untrashCard(ids);
        if (back.error) return setSaveError(back.error);
        markGone(threadId, false);
        setUnsorted((prev) => byDate([...prev.filter((x) => x !== threadId), threadId]));
      },
    });
    return true;
  };

  // Off its status, if it's in one; says where it was, to put it back.
  const takeOff = (threadId: string) => {
    const lane = lanesRef.current.find((l) => l.threadIds.includes(threadId));
    if (!lane) return null;
    setLanes((prev) => prev.map((l) => ({ ...l, threadIds: l.threadIds.filter((t) => t !== threadId) })));
    return { laneId: lane.id, at: lane.threadIds.indexOf(threadId), since: lane.since[threadId] };
  };
  const putBack = (threadId: string, home: { laneId: string; at: number; since?: string }) => {
    const lane = lanesRef.current.find((l) => l.id === home.laneId);
    const rest = lane?.threadIds.filter((t) => t !== threadId) ?? [];
    const threadIds = [...rest.slice(0, home.at), threadId, ...rest.slice(home.at)];
    setLanes((prev) =>
      prev.map((l) => (l.id === home.laneId ? { ...l, threadIds, since: home.since ? { ...l.since, [threadId]: home.since } : l.since } : l)),
    );
    if (lane?.finished)
      setEmails((prev) => (prev[threadId] ? { ...prev, [threadId]: { ...prev[threadId], done: true, doneLaneId: lane.id } } : prev));
    return threadIds;
  };
  const putBackSaved = async (threadId: string, home: { laneId: string; at: number; since?: string }) => {
    const threadIds = putBack(threadId, home);
    await save(
      () => arrangeEmails(workspace.id, { lanes: [{ laneId: home.laneId, threadIds }], unsorted: [], snapshots: [] }),
      () => void takeOff(threadId),
    );
  };

  // Says whether it saved. A card on the board leaves it, without being done.
  const fileNow = async (threadId: string, filed: boolean, labelIds?: string[]): Promise<boolean> => {
    const e = emailsRef.current[threadId] ?? emails[threadId];
    if (!e) return false;
    if (filed) acted.current = Date.now();
    const home = filed ? takeOff(threadId) : null;
    if (filed && selected === threadId) setSelected(null);
    const set = (v: boolean) =>
      setEmails((prev) => (prev[threadId] ? { ...prev, [threadId]: { ...prev[threadId], hidden: v, ...(v ? { done: false, doneLaneId: null } : {}) } } : prev));
    set(filed);
    // Filing also archives it in Gmail (out of the inbox); unfiling puts it back.
    // labelIds: labels set a moment ago, so the saved ones aren't put back as they were.
    const ok = await save(
      async () => {
        const after = await setHidden({ ...snapshotOf(e), ...(labelIds ? { labelIds } : {}) }, filed);
        setEmails((prev) => {
          const cur = prev[threadId];
          if (!cur) return prev;
          return {
            ...prev,
            [threadId]: {
              ...cur,
              labelIds: after[cur.threadId] ?? cur.labelIds,
              threads: cur.threads.map((t) => ({ ...t, labelIds: after[t.threadId] ?? t.labelIds })),
            },
          };
        });
      },
      () => {
        set(!filed);
        if (home) putBack(threadId, home);
      },
    );
    if (ok && filed)
      setUndo({
        text: home ? `Removed “${e.title}” from the board: kept in the Inbox tab.` : `Archived “${e.title}”.`,
        run: async () => {
          setUndo(null);
          if ((await fileNow(threadId, false)) && home) await putBackSaved(threadId, home);
        },
      });
    return ok;
  };

  // Only labelled things are filed: anything without a label asks for one first
  // (the rest of the mail is ignored or deleted, not filed).
  const [fileAsk, setFileAsk] = useState<string[] | null>(null);
  const [askArchive, setAskArchive] = useState(false); // fileAsk came from the Archive drop
  // Quick label: add a label to an email without filing it.
  const [labelAsk, setLabelAsk] = useState<string[] | null>(null);
  // Where it was dropped, when that's a label's row: offered first in the picker.
  const [labelHint, setLabelHint] = useState<{ suggest?: string[]; level?: string } | null>(null);
  const file = (threadId: string, filed: boolean) => fileMany([threadId], filed);
  const fileMany = (ids: string[], filed = true) => {
    const known = ids.filter((id) => emails[id]);
    if (!filed) return void known.forEach((id) => void fileNow(id, false));
    const ready = known.filter((id) => hasOwnLabel(emails[id]));
    ready.forEach((id) => void fileNow(id, true));
    const ask = known.filter((id) => !ready.includes(id));
    if (ask.length) setFileAsk(ask);
  };
  // Label them, then file them. Returns an error to show in the dialog.
  const fileUnder = async (ids: string[], label: { id: string } | { name: string }, andFile = true): Promise<string | undefined> => {
    let labelId: string;
    if ("id" in label) labelId = label.id;
    else {
      const made = await createWorkspace(label.name);
      if (made.error || !made.label) return made.error ?? "Couldn't create the label.";
      labelId = made.label.id;
      reloadLabels(made.label);
    }
    for (const id of ids) {
      const res = await setEmailLabels(id, [labelId], []);
      if (res.error || !res.labelIds) return res.error ?? "Couldn't add the label.";
      const labelIds = res.labelIds;
      setEmails((prev) => {
        const cur = prev[id];
        if (!cur) return prev;
        return { ...prev, [id]: { ...cur, labelIds, threads: cur.threads.map((t) => (t.threadId === id ? { ...t, labelIds } : t)) } };
      });
      if (andFile) void fileNow(id, true, labelIds);
    }
    if (andFile) settleWaitingFile(ids, true);
    setFileAsk(null);
    setLabelAsk(null);
    setLabelHint(null);
    return undefined;
  };

  // Take a label off a card: off every email on it that has it, or the card would still carry it.
  const removeLabelFrom = async (cardId: string, labelId: string): Promise<string | undefined> => {
    const e = emails[cardId];
    if (!e) return undefined;
    const carrying = [{ threadId: e.threadId, labelIds: e.labelIds }, ...e.threads.filter((t) => t.threadId !== e.threadId)].filter((t) => t.labelIds.includes(labelId));
    const after = new Map<string, string[]>();
    for (const t of carrying) {
      const res = await setEmailLabels(t.threadId, [], [labelId]);
      if (res.error || !res.labelIds) return res.error ?? "Couldn't take the label off.";
      after.set(t.threadId, res.labelIds);
    }
    setCardLabels(cardId, after);
    boardChanged();
    return undefined;
  };

  // Dropped on Delete in the sidebar, with Undo: mail goes to Gmail's Trash; a
  // ticket with no email is deleted once the Undo has gone (until then it's only
  // out of sight, so Undo has nothing to put back but the board).
  const dropDelete = async (id: string) => {
    const e = emailsRef.current[id] ?? emails[id];
    if (!e) return;
    if (!e.local) return void (await trash(id));
    acted.current = Date.now();
    if (selected === id) setSelected(null);
    const before = { lanes, unsorted };
    markGone(id, true);
    apply({ lanes: lanes.map((l) => ({ ...l, threadIds: l.threadIds.filter((x) => x !== id) })), unsorted: unsorted.filter((x) => x !== id) });
    const timer = setTimeout(() => {
      void save(() => deleteTicket(id), () => {
        markGone(id, false);
        apply(before);
      });
    }, UNDO_MS);
    setUndo({
      text: `Deleted “${e.title}”.`,
      run: () => {
        clearTimeout(timer);
        setUndo(null);
        markGone(id, false);
        apply(before);
      },
    });
  };

  // Dropped on Ignore sender in the sidebar, or from the open card, with Undo:
  // that sender's mail stays out of To do from now on (listed in Settings).
  // Nothing changes in Gmail, and a card already in a list stays where it is.
  const ignoreSender = async (id: string) => {
    const e = emailsRef.current[id] ?? emails[id];
    if (!e || e.local) return;
    const address = senderAddress(e.from);
    if (!address.includes("@")) return;
    if (me && address === me.toLowerCase()) return setSaveError("That's your own address, so it can't be ignored.");
    acted.current = Date.now();
    const before = ignoredList;
    setIgnoredList((list) => (list.includes(address) ? list : [...list, address]));
    if (selected === id && !lanesRef.current.some((l) => l.threadIds.includes(id))) setSelected(null);
    try {
      setIgnoredList(await ignoreSenders([address]));
    } catch {
      setIgnoredList(before);
      return setSaveError("Couldn't ignore that sender. Check your connection and try again.");
    }
    setUndo({
      text: `Ignoring ${address}. Their mail stays out of To do.`,
      run: async () => {
        setUndo(null);
        setIgnoredList(await unignoreSender(address));
      },
    });
  };

  // Dropped on a label in the sidebar: labelled and filed, with Undo.
  const fileInto = async (id: string, labelId: string) => {
    const e = emails[id];
    if (!e) return;
    const had = e.labelIds.includes(labelId);
    const hide = (hidden: boolean) => setEmails((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], hidden } } : prev));
    acted.current = Date.now();
    const home = takeOff(id); // from the board, if it's on it
    hide(true); // gone straight away
    const err = await fileUnder([id], { id: labelId }).catch(() => "Couldn't remove that from the board. Check your connection and try again.");
    if (err) {
      hide(false);
      if (home) putBack(id, home);
      return setSaveError(err);
    }
    noteLabelUsed(labelId);
    boardChanged();
    setUndo({
      text: `Removed “${e.title}” from the board, under ${(labelNames.get(labelId) ?? "the label").split("/").join(" › ")}.`,
      run: async () => {
        setUndo(null);
        let labelIds: string[] | undefined;
        if (!had) {
          const res = await setEmailLabels(id, [], [labelId]);
          if (res.error || !res.labelIds) return setSaveError(res.error ?? "Couldn't take the label off.");
          labelIds = res.labelIds;
          const back = res.labelIds;
          setEmails((prev) => {
            const cur = prev[id];
            if (!cur) return prev;
            return { ...prev, [id]: { ...cur, labelIds: back, threads: cur.threads.map((t) => (t.threadId === id ? { ...t, labelIds: back } : t)) } };
          });
        }
        if ((await fileNow(id, false, labelIds)) && home) await putBackSaved(id, home);
      },
    });
  };

  // Filing from the waiting list: says whether it was filed, so the row can go.
  // When a label has to be picked first, that answer waits for the dialog.
  const waitingFile = useRef<{ threadId: string; resolve: (filed: boolean) => void } | null>(null);
  const settleWaitingFile = (ids: string[] | null, filed: boolean) => {
    const w = waitingFile.current;
    if (!w || (ids && !ids.includes(w.threadId))) return;
    waitingFile.current = null;
    w.resolve(filed);
  };
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if ((ev.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable='true']")) return;
      if (labelAsk || fileAsk || waitAsk) return;
      // The card the keys act on: the open one, or else the one under the pointer (as in Trello).
      const hovered = document.querySelector<HTMLElement>("[data-card]:hover")?.dataset.card ?? null;
      const target = selected ?? (hovered && emails[hovered] ? hovered : null);
      const key = ev.key.toLowerCase();
      // L: label it; with no card open or pointed at, find a label in the sidebar.
      if (!target) {
        const find = document.querySelector<HTMLInputElement>('input[aria-label="Find a label"]');
        if (key === "l" && find) {
          ev.preventDefault();
          find.focus();
        }
        return;
      }
      if (key === "l") {
        ev.preventDefault();
        setLabelHint(null);
        setLabelAsk([target]);
      } else if (ev.key === "#" && !emails[target]?.local) {
        ev.preventDefault();
        void trash(target);
      } else if ((key === "f" || key === "h") && !emails[target]?.hidden) {
        ev.preventDefault();
        void file(target, true);
      } else if (/^[1-9]$/.test(ev.key) && shownLanes[Number(ev.key) - 1]) {
        ev.preventDefault();
        void place(target, shownLanes[Number(ev.key) - 1].id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Opening a card notes when, for Today's "Opened today". It isn't dealt with
  // by being opened: New and new replies stay marked until it's moved,
  // acknowledged, or answered.
  useEffect(() => {
    if (!selected) return;
    void markOpened(selected).catch(() => {});
  }, [selected]);
  // Moved to another list by hand: no longer new either.
  const laneWas = useRef(laneOfCard);
  useEffect(() => {
    const before = laneWas.current;
    laneWas.current = laneOfCard;
    const moved = [...laneOfCard].filter(([t, l]) => before.has(t) && before.get(t) !== l && emailsRef.current[t]?.fresh).map(([t]) => t);
    if (!moved.length) return;
    setEmails((prev) => {
      const next = { ...prev };
      for (const t of moved) if (next[t]) next[t] = { ...next[t], fresh: false };
      return next;
    });
  }, [laneOfCard]);

  // Opening a thread on a card reads it (and marks it read in Gmail). Its new
  // reply stays marked: reading isn't dealing with it.
  const seenThread = (cardId: string, threadId: string) => {
    setEmails((prev) => {
      const e = prev[cardId];
      if (!e || threadId !== cardId || !e.unread) return prev;
      return { ...prev, [cardId]: { ...e, unread: false } };
    });
  };

  // Where a status added on this label can sit: any it inherits.
  const parents = board.filter((l) => !l.parentId && !l.hidden);
  const newInId = parents.find((l) => l.id === newIn)?.id ?? (parents.find((l) => !l.finished) ?? parents[0])?.id ?? "";
  // The side panel: beside the board on a desktop, the last column on a phone.
  const [sideOpen] = useRightOpen();
  // Wide to start with: triage is read here. (A new key, so the old narrow width doesn't stick.)
  const sideWidth = useStoredWidth("mte.w.right", 520, 300, 960);
  const onBoard = useMemo(
    () => shownLanes.filter((l) => !l.finished).flatMap((l) => l.threadIds.filter((t) => emails[t]).map((t) => ({ card: emails[t], status: l.name }))),
    [shownLanes, emails],
  );
  // New mail isn't shown here: it's triaged in the Inbox. Only an email opened
  // from a link (not on the board yet) and tickets not in a list sit at the top
  // of the first list, to put somewhere.
  const loose = useMemo(
    () => [
      ...(pulledId ? [pulledId] : []),
      ...unsorted.filter((t) => t !== pulledId && emails[t]?.local && !emails[t].hidden && !placed.has(t) && !gone.has(t) && inLens(emails[t])),
    ],
    [pulledId, unsorted, emails, placed, gone, inLens],
  );
  const withNew = (lane: BoardLane): BoardLane => ({
    ...lane,
    threadIds: [...loose.filter((t) => emails[t] && !emails[t].partOf && !lane.threadIds.includes(t)), ...lane.threadIds],
  });
  // Every open card in a list, and tickets not in one yet: what the columns are worked out from.
  const openCards = useMemo(() => {
    const seen = new Set<string>();
    return [...onBoard.map((x) => x.card), ...loose.flatMap((t) => emails[t] ?? [])].filter((c) => !c.done && !c.partOf && !seen.has(c.threadId) && !!seen.add(c.threadId));
  }, [onBoard, loose, emails]);
  const lensPath = lens ? (labelNames.get(lens.labelId) ?? lens.name) : null;
  const states = useMemo(() => {
    const clock = { today: dayOf(new Date()), now: new Date(), myName };
    return openCards.map((c) => cardState(c, clock));
  }, [openCards, myName]);
  const stateCounts = useMemo(() => {
    const out = new Map<CardState, number>();
    for (const p of states) out.set(p.state, (out.get(p.state) ?? 0) + 1);
    return out;
  }, [states]);
  // The last of a kind dealt with: back to all of them, not an empty board.
  const showOnly = by !== "next" && only && stateCounts.has(only) ? only : null;
  const cutColumns = useMemo(
    () =>
      by === "list"
        ? []
        : columnsFrom(by, showOnly ? states.filter((p) => p.state === showOnly) : states, {
            under: lensPath,
            // The user's own labels only (not Inbox, Starred).
            namesOf: (p) => cardLabelIds(p.card).flatMap((id) => (id.startsWith("Label_") && labelNames.get(id)) || []),
            myName,
          }),
    [by, states, showOnly, lensPath, labelNames, myName],
  );
  // Finished cards stay on show by next step, to export or archive.
  const finishedCards = by === "next" && shownLanes.some((l) => l.finished) ? shownLanes.filter((l) => l.finished).flatMap((l) => l.threadIds.flatMap((t) => (emails[t] && !emails[t].partOf ? [emails[t]] : []))) : null;
  // The dragged card could go in Done: there's a Done list, and it isn't in it.
  const canFinish = !!activeId && by !== "list" && view === "lanes" && shownLanes.some((l) => l.finished) && !lanes.some((l) => l.finished && l.threadIds.includes(activeId));
  // In the lists, just the open cards of the kind picked.
  const kindOf = useMemo(() => new Map(states.map((p) => [p.card.threadId, p.state])), [states]);
  const picked = (l: BoardLane): BoardLane => (showOnly ? { ...l, threadIds: l.threadIds.filter((t) => kindOf.get(t) === showOnly) } : l);
  const inView = useMemo(() => (view === "lanes" && by === "next" ? new Set(openCards.map((c) => c.threadId)) : null), [view, by, openCards]);
  const sidePanel = (
    <SidePanel
      inView={inView}
      onBoard={onBoard}
      live={emails}
      gone={gone}
      inLensIds={inLensIds}
      toggleTask={toggleTask}
      onChase={(card, log) => void chase(card, log)}
      onOpen={openAny}
      labelName={lens?.name ?? null}
      summaryHref={lens ? `/summary/${encodeURIComponent(lens.labelId)}` : null}
      onCreateTask={(t, due) => newCard(t, { filed: true, task: true, ...due })}
      openId={selected}
      chats={
        <ChatList
          chats={chats.filter((c) => inLensIds(c.labelIds))}
          onOpen={(c) => {
            setChatNote("");
            setOpenChatId(c.id);
          }}
        />
      }
    />
  );
  // ----- open labels and cards, as tabs -----
  // Labels and cards left open while you work on them, remembered in this
  // browser. Opening one adds its tab; the address names the one showing, so
  // Back, a refresh or a link all land on it.
  const [tabIds, setTabIds] = useState<string[]>(() => keptTabs.ids);
  const boardTab = labelTab(lens?.labelId ?? ALL);
  const tabsRestored = useRef(false);
  useEffect(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(TABS_KEY) ?? "[]");
      if (Array.isArray(saved)) setTabIds((now) => [...new Set([...saved.filter((x): x is string => typeof x === "string"), ...now])]);
    } catch {}
    tabsRestored.current = true;
  }, []);
  // A board on show has its tab, also on coming back to it from a card.
  useEffect(() => {
    if (!selected) setTabIds((t) => (t.includes(boardTab) ? t : [...t, boardTab]));
  }, [selected, boardTab]);
  useEffect(() => {
    if (!tabsRestored.current) return;
    keptTabs.ids = tabIds;
    try {
      localStorage.setItem(TABS_KEY, JSON.stringify(tabIds));
    } catch {}
  }, [tabIds]);
  useEffect(() => {
    if (selected) setTabIds((t) => (t.includes(selected) ? t : [...t, selected]));
  }, [selected]);
  // A card merged into another goes; its tab with it.
  useEffect(() => {
    setTabIds((t) => {
      const keep = t.filter((id) => !emails[id]?.partOf);
      return keep.length === t.length ? t : keep;
    });
  }, [emails]);
  // Tabs opened on another board: fetched once, and dropped if the card no longer exists.
  const missingTabs = tabIds.filter((id) => !tabLabelId(id) && !emails[id]).join(",");
  useEffect(() => {
    if (!missingTabs) return;
    const ids = missingTabs.split(",");
    void refreshEmails(ids).then(
      (r) => {
        mergeEmails(r.emails);
        if (!r.error) setTabIds((t) => t.filter((id) => !ids.includes(id) || r.emails.some((e) => e.threadId === id)));
      },
      () => {},
    );
  }, [missingTabs, mergeEmails]);
  const tabs: CardTab[] = tabIds.flatMap((id): CardTab[] => {
    const kept = keptTabs.shown.find((t) => t.id === id);
    const labelId = tabLabelId(id);
    if (labelId) {
      const path = labelId === ALL ? "All" : (labelNames.get(labelId) ?? (id === boardTab ? title : undefined));
      // No name: the labels aren't here yet, or this one's been deleted.
      if (!path) return kept && !labelNames.size ? [kept] : [];
      return [{ id, title: path.split("/").pop()!, number: null, labelIds: [], fresh: false, label: { path: path.split("/").join(" › "), color: labelId === ALL ? undefined : colorOf(labelId) } }];
    }
    const e = emails[id];
    // Not on this board yet: as it was until it's fetched.
    if (!e) return kept && !gone.has(id) ? [kept] : [];
    return !e.partOf && !gone.has(id) ? [{ id, title: e.title, number: e.number, labelIds: cardLabelIds(e), fresh: e.newReply }] : [];
  });
  useEffect(() => {
    if (tabsRestored.current) keptTabs.shown = tabs;
  });
  const selectTab = (id: string) => {
    const labelId = tabLabelId(id);
    if (!labelId) return openAny(id);
    if (id === boardTab) return setSelected(null);
    startNavigation();
    router.push(`/l/${encodeURIComponent(labelId)}`);
  };
  // Closing the tab showing goes to the one beside it. With none left, nothing
  // is chosen for you: an empty page.
  const closeTab = (id: string) => {
    const i = tabs.findIndex((t) => t.id === id);
    const rest = tabs.filter((t) => t.id !== id);
    setTabIds((t) => t.filter((x) => x !== id));
    if (!rest.length) {
      startNavigation();
      return router.push("/open");
    }
    if (id !== (selected ?? boardTab)) return;
    const beside = [rest[i], rest[i - 1]].filter(Boolean);
    const card = beside.find((t) => !t.label);
    if (card) setSelected(card.id);
    else if (rest.some((t) => t.id === boardTab)) setSelected(null);
    else selectTab(beside[0].id);
  };
  const moveTab = (id: string, before: string | null) =>
    setTabIds((t) => {
      const rest = t.filter((x) => x !== id);
      const at = before ? rest.indexOf(before) : -1;
      return at < 0 ? [...rest, id] : [...rest.slice(0, at), id, ...rest.slice(at)];
    });
  // Back on the board, focus returns to the card you had open (for the keyboard
  // and screen readers, which would otherwise be left at the top of the page).
  const lastOpen = useRef<string | null>(null);
  useEffect(() => {
    if (selected) {
      lastOpen.current = selected;
      return;
    }
    const was = lastOpen.current;
    lastOpen.current = null;
    if (was) document.querySelector<HTMLElement>(`[data-card="${window.CSS.escape(was)}"]`)?.focus({ preventScroll: false });
  }, [selected]);
  // Stepping through a list swaps the card in its tab rather than opening a tab per card.
  const stepTo = (id: string) => {
    const from = selected;
    setTabIds((t) => (t.includes(id) ? t : t.map((x) => (x === from ? id : x))));
    setSelected(id);
  };

  // The address follows the open card: opening one from the board adds a history
  // entry (so Back returns to the board), switching between cards replaces it.
  const pushedCard = useRef(false);
  useEffect(() => {
    const url = new URL(window.location.href);
    const inUrl = url.searchParams.get("thread");
    if (selected === inUrl) return;
    if (selected) {
      url.searchParams.set("thread", selected);
      if (inUrl) window.history.replaceState(null, "", url);
      else {
        window.history.pushState(null, "", url);
        pushedCard.current = true;
      }
    } else if (pushedCard.current) {
      pushedCard.current = false;
      window.history.back();
    } else {
      url.searchParams.delete("thread");
      window.history.replaceState(null, "", url);
    }
  }, [selected]);
  const openLatest = useRef(openAny);
  useEffect(() => {
    openLatest.current = openAny;
  });
  useEffect(() => {
    const onPop = () => {
      const t = new URL(window.location.href).searchParams.get("thread");
      pushedCard.current = false;
      if (t) openLatest.current(t);
      else setSelected(null);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // The cards either side of the open one in its list, as the board shows them.
  const cardNav = useMemo((): CardNav | undefined => {
    if (!selected) return undefined;
    const lane = lanes.find((l) => l.threadIds.includes(selected));
    if (!lane) return undefined;
    const ids = lane.threadIds.filter((t) => emails[t] && !emails[t].partOf && !gone.has(t) && inLens(emails[t]));
    const i = ids.indexOf(selected);
    if (i < 0 || ids.length < 2) return undefined;
    return {
      label: `${i + 1} of ${ids.length} in ${nameOf(lane)}`,
      prev: i > 0 ? () => stepTo(ids[i - 1]) : undefined,
      next: i < ids.length - 1 ? () => stepTo(ids[i + 1]) : undefined,
    };
    // stepTo only reads `selected`, already a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, lanes, emails, gone, inLens, nameOf]);

  const selectedEmail = selected ? emails[selected] : undefined;
  const tabStrip =
    tabs.length > 0 ? (
      <CardTabs
        tabs={tabs}
        active={selectedEmail ? selected! : boardTab}
        onSelect={selectTab}
        onClose={closeTab}
        onMove={moveTab}
      />
    ) : null;
  const activeEmail = activeId ? emails[activeId] : undefined;

  return (
    <CardBoardContext.Provider value={cardBoard}>
    <DndContext
      id="label-board" // stable id avoids an SSR/client hydration mismatch in dnd-kit's aria ids
      sensors={sensors}
      collisionDetection={collision}
      modifiers={[cardUnderPointer]}
      // Only right at the edges, so the board doesn't slide away from where you're aiming.
      autoScroll={{ threshold: { x: 0.04, y: 0.08 }, acceleration: 6 }}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={() => {
        if (snapshot.current) apply(snapshot.current);
        snapshot.current = null;
        armLink(null);
        setDropLine(null);
        setActiveId(null);
        setOverLane(null);
        setFromDock(false);
        setListDrag(false);
        holdTab(false);
        setFileDrop({ dragging: false, over: null });
        setOverSide(false);
      }}
    >
      <div className="flex h-full min-h-0">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {tabStrip}
        {selectedEmail && (
          <EmailPanel
            key={selectedEmail.threadId}
            email={selectedEmail}
            initialDraftId={selectedEmail.threadId === initialThreadId ? initialDraftId : undefined}
            workspaceLabelId={sourceLabelId}
            onLabelsChange={(byThread) => {
              const t = selectedEmail.threadId;
              // Every changed thread, so the board sees the card's labels as they are now
              // (a label taken off leaves this label's board straight away).
              setCardLabels(t, new Map(Object.entries(byThread)));
              boardChanged();
              const labelIds = byThread[t];
              if (!labelIds) return;
              // Labels never move a card out of its status. An unsorted email that
              // loses this column's label (archived, for the Inbox) leaves the column;
              // one that gains it joins.
              if (!labelIds.includes(listLabelId)) setUnsorted((prev) => prev.filter((x) => x !== t));
              else if (!containerOf(t, { lanes, unsorted })) setUnsorted((prev) => byDate([...prev, t]));
            }}
            onChange={(e) => mergeEmails([e])}
            onRelabelled={(cards) => mergeEmails(cards.filter((c) => emailsRef.current[c.threadId]))}
            onSeenThread={(t) => seenThread(selectedEmail.threadId, t)}
            cardChoices={cardChoices}
            onAddToCard={async (cardThreadId) => {
              const err = await addToCard(selectedEmail, cardThreadId);
              if (!err) stepTo(cardThreadId);
              return err;
            }}
            onAddThread={async (thread) => {
              const res = await addThreadToCard(selectedEmail.threadId, thread);
              if (res.error || !res.card) return res.error ?? "Couldn't add that email.";
              absorb(res.card, thread.threadId);
              return undefined;
            }}
            onRemoveThread={async (threadId) => {
              const res = await removeThreadFromCard(threadId);
              if (res.error || !res.card) return res.error ?? "Couldn't take that email off.";
              mergeEmails([res.card, ...(res.thread ? [res.thread] : [])]);
              // It stays in the card's status, just below it; or joins the first column.
              const cardId = selectedEmail.threadId;
              if (lanes.some((l) => l.threadIds.includes(cardId)))
                setLanes((prev) => prev.map((l) => ({ ...l, threadIds: l.threadIds.flatMap((x) => (x === cardId ? [x, threadId] : [x])) })));
              else setUnsorted((prev) => byDate([...prev.filter((x) => x !== threadId), threadId]));
              return undefined;
            }}
            onSplit={async (pick, to) => {
              const cardId = selectedEmail.threadId;
              const res = await tracked(splitOff(cardId, pick, to));
              if ("error" in res) return res.error;
              const newId = res.to.threadId;
              const without = (ids: string[]) => ids.filter((x) => x !== newId);
              mergeEmails([res.card, res.to]);
              // A new card goes just below this one, as the server put it.
              if (res.made && res.laneId) setLanes((prev) => prev.map((l) => (l.id === res.laneId ? { ...l, threadIds: without(l.threadIds).flatMap((x) => (x === cardId ? [x, newId] : [x])) } : l)));
              else if (res.made) setUnsorted((prev) => [newId, ...without(prev)]);
              boardChanged();
              setUndo({
                text: `Moved to “${res.to.title}”.`,
                run: async () => {
                  setUndo(null);
                  const back = await tracked(undoSplitOff(res.undo)).catch(() => ({ error: "Couldn't undo that. Check your connection and try again." }));
                  if (back.error !== undefined) return setSaveError(back.error);
                  mergeEmails([back.card, ...(back.to ? [back.to] : [])]);
                  if (res.made && !back.to) {
                    setLanes((prev) => prev.map((l) => ({ ...l, threadIds: without(l.threadIds) })));
                    setUnsorted(without);
                  }
                  boardChanged();
                },
              });
              return undefined;
            }}
            onTrash={() => void trash(selectedEmail.threadId)}
            onAcknowledge={() => acknowledge(selectedEmail.threadId)}
            proposals={proposals.filter((x) => x.cardId === selectedEmail.threadId)}
            onDecide={decide}
            onOpenCard={openAny}
            onIgnoreSender={
              !!me && senderAddress(selectedEmail.from) === me.toLowerCase() ? undefined : () => void ignoreSender(selectedEmail.threadId)
            }
            onDelete={async () => {
              const t = selectedEmail.threadId;
              const before = { lanes, unsorted };
              setSelected(null);
              markGone(t, true);
              apply({ lanes: lanes.map((l) => ({ ...l, threadIds: l.threadIds.filter((x) => x !== t) })), unsorted: unsorted.filter((x) => x !== t) });
              await save(() => deleteTicket(t), () => {
                markGone(t, false);
                apply(before);
              });
            }}
            onClose={() => setSelected(null)}
            tabs={tabStrip}
            nav={cardNav}
          />
        )}
        <ColumnTabs
          view={view}
          onView={changeView}
          columns={[
            { id: "side", name: "Today", count: null },
            ...(view !== "lanes"
              ? [{ id: view, name: view === "emails" ? "Archive" : "Calendar", count: null }]
              : by !== "list"
                ? [...cutColumns.map((c) => ({ id: c.key, name: c.title, count: c.cards.length })), ...(finishedCards ? [{ id: "done", name: "Done", count: finishedCards.length }] : [])]
              : [...shownLanes.map((l, i) => ({ id: l.id, name: l.name, count: picked(i === 0 ? withNew(l) : l).threadIds.length })), { id: "add", name: "+ Status", count: null }]),
          ]}
        />
        {!wide && view === "lanes" && <BoardCuts by={by} onBy={setBy} only={showOnly} onOnly={setOnly} counts={stateCounts} />}
        {/* On phones this row scrolls sideways, one view per screen; on desktop it dissolves. */}
        <div className="flex min-h-0 flex-1 snap-x snap-mandatory overflow-x-auto [scrollbar-width:none] md:contents">

        {/* Desktop: a view switch above the board. On phones it sits in the column tabs. */}
        {/* The wrapper carries the board's background on desktop; on phones it dissolves and each section carries its own. */}
        <div className="board-bg flex min-h-0 min-w-0 flex-1 flex-col max-md:contents">
        {/* The view switch, and in the middle where you are: All, or the label's path. */}
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 px-4 pt-3 max-md:hidden">
          <ViewSwitch view={view} onView={changeView} />
          <BoardTitle
            path={lens ? (labelNames.get(lens.labelId) ?? lens.name) : null}
            color={lens ? colorOf(lens.labelId) : undefined}
            customised={customisedHere}
          />
          <div className="flex items-center justify-end gap-2">
            {lens && (
              <Link href={`/summary/${encodeURIComponent(lens.labelId)}`} className="btn" title="Everything under this label on one page, with a PDF">
                Summary
              </Link>
            )}
            <ProposalsButton proposals={proposals} onDecide={decide} onDecideAll={decideAll} onOpen={openAny} />
          </div>
        </div>
        {wide && view === "lanes" && <BoardCuts by={by} onBy={setBy} only={showOnly} onOnly={setOnly} counts={stateCounts} />}
        {/* Kept (out of sight) while a row dragged from it is carried over to the lanes. */}
        {(view === "emails" || listDrag) && (
          <section
            id="col-emails"
            aria-hidden={view !== "emails" || undefined}
            className={view === "emails" ? "animate-fade-in board-bg flex min-h-0 min-w-0 flex-1 p-4 md:bg-transparent! md:bg-none! md:shadow-none! max-md:w-[calc(100vw-1.5rem)] max-md:flex-none max-md:shrink-0 max-md:snap-start max-md:p-3" : "pointer-events-none fixed top-0 left-0 h-px w-px overflow-hidden opacity-0"}
          >
            <ListView
              labelId={sourceLabelId}
              isInbox={isInbox}
              labelName={title}
              emails={emails}
              inLens={inLens}
              statusOf={statusOf}
              mergeEmails={mergeEmails}
              onNew={async (t) => {
                if (lens) return newCard(t, { filed: true });
                const card = await newCard(t);
                setFileAsk([card.threadId]);
                return card;
              }}
              onOpen={openAny}
              onUnfile={(id) => {
                void file(id, false);
                if (!containerOf(id, { lanes, unsorted })) setUnsorted((prev) => byDate([...prev, id]));
              }}
            />
          </section>
        )}
        {view === "emails" ? null : view === "calendar" ? (
          <section
            id="col-calendar"
            className="animate-fade-in board-bg flex min-h-0 min-w-0 flex-1 p-4 md:bg-transparent! md:bg-none! md:shadow-none! max-md:w-[calc(100vw-1.5rem)] max-md:flex-none max-md:shrink-0 max-md:snap-start max-md:overflow-y-auto max-md:p-3"
          >
            <CalendarBoard
              labelId={sourceLabelId}
              cardIds={[...shownLanes.flatMap((l) => l.threadIds), ...shownUnsorted]}
              emails={emails}
              statusOf={statusOf}
              mergeEmails={mergeEmails}
              onOpen={openAny}
              onReschedule={reschedule}
              onRenameTask={renameTask}
              // A new card starts in the first list on the left, like one added there.
              onNew={async (t, due) => void (await newCard(t, { ...due, laneId: shownLanes[0]?.id }))}
            />
          </section>
        ) : (
        <section className="animate-fade-in board-bg flex min-h-0 min-w-0 flex-1 gap-4 overflow-x-auto p-4 md:[container-type:inline-size] md:bg-transparent! md:bg-none! md:shadow-none! max-md:flex-none max-md:gap-3 max-md:overflow-visible max-md:p-3">
          {by !== "list" ? (
            <BoardColumns
              by={by}
              columns={cutColumns}
              done={finishedCards}
              takesLabel={(labelId) => !!activeId && !!emails[activeId] && lacksLabel(emails[activeId], labelId)}
              takesDone={canFinish}
              onOpen={openAny}
              onChase={(card, log) => void chase(card, log)}
              onNew={async (t) => void (await newCard(t, { laneId: shownLanes.find((l) => !l.finished)?.id, task: true }))}
              onFromWhatsApp={() => setChatCardLane(shownLanes.find((l) => !l.finished)?.id ?? null)}
              onArchive={(ids) => {
                const lane = shownLanes.find((l) => l.finished);
                if (lane) void archiveDone(lane.id, ids);
              }}
            />
          ) : (
          <>
          {shownLanes.map((own, i) => {
            const lane = picked(i === 0 ? withNew(own) : own);
            return (
            <Lane
              key={lane.id}
              lane={lane}
              emails={emails}
              labelId={sourceLabelId}
              isFirst={i === 0}
              isLast={i === shownLanes.length - 1}
              inherited={!isOwn(lane)}
              aboveName={aboveName}
              insideName={lane.parentId && isOwn(lane) ? (board.find((l) => l.id === lane.parentId)?.name ?? null) : null}
              onShow={() => setHiddenHere(lane.id, false)}
              onMove={(dir) => moveLane(lane.id, dir)}
              onRename={(name) => renameHere(lane, name)}
              onDelete={() => removeLane(lane)}
              onFinishedChange={async (on) => {
                const all = withDescendants(lanes, lane.id);
                const set = (v: boolean) => setLanes((prev) => prev.map((l) => (all.has(l.id) ? { ...l, finished: v } : l)));
                set(on);
                await save(() => setLaneFinished(lane.id, on), () => set(!on));
              }}
              onOpen={setSelected}
              rows={orderedRows}
              rowOf={rowOf}
              sections={sectionsIn(lane.id)}
              sectionOfCard={(t) => sectionOf(laneOfCard.get(t)) ?? lane.id}
              dragging={!!activeId}
              onAddSection={(name) => addSection(lane.id, name)}
              onRenameSection={(x, name) => renameHere(x, name)}
              onDeleteSection={(x) => removeLane(x)}
              isOwnSection={(x) => isOwn(x)}
              cheer={justDone === lane.id}
              onArchive={(ids) => archiveDone(lane.id, ids ?? lane.threadIds)}
              onRestoreArchived={() => void restoreArchived(lane.id)}
              cardCount={own.threadIds.length}
              onNew={async (t) => {
                setOnly(null); // or it could be out of sight
                await newCard(t, { laneId: lane.id });
              }}
              onFromWhatsApp={() => setChatCardLane(lane.id)}
              // Rows only group cards by label: dropped among them a card just goes in the list, so the list
              // lights up, not a row. A row's heading gives it that label: those that would are marked while
              // it's dragged, and the list it's over adds the labels it has no cards of, as headings alone.
              // A card with no label yet can go anywhere in a row: it's asked for a label with that one first.
              rowsRelabel={!lens && !!activeId && !!emails[activeId] && !hasOwnLabel(emails[activeId])}
              showEmptyRows={!!activeId && overLane === lane.id}
              takesLabel={(labelId) => !!activeId && !!emails[activeId] && lacksLabel(emails[activeId], labelId)}
              over={!!activeId && overLane === lane.id}
              width={laneWidth}
              laneCount={shownLanes.length}
              colors={LANE_THEMES[i % LANE_THEMES.length]}
              icon={look.icons.lanes[i % look.icons.lanes.length]}
            />
            );
          })}
          <div id="col-add" className="w-64 shrink-0 snap-start space-y-2 max-md:w-[80vw]">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newLane.trim() || (level && !newInId)) return;
                await save(
                  async () => {
                    const lane = await createLane(workspace.id, newLane, level ? { labelId: level, parentId: newInId } : undefined);
                    setLanes((prev) => [...prev, lane]);
                    setNewLane("");
                  },
                  () => {},
                );
              }}
              className="relative"
            >
              <ThemeIcon icon={look.icons.addLane} size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2" />
              <input
                value={newLane}
                onChange={(e) => setNewLane(e.target.value)}
                placeholder={lens ? `Add status for ${title}` : "Add status"}
                title={level ? `Statuses flow down from ${aboveName}. What you change here is for ${title.split("/").pop()} and its sub-labels.` : undefined}
                className="w-full rounded-2xl border-2 border-dashed border-faint bg-cream/85 py-2 pr-3 pl-9 text-sm font-semibold text-bark outline-none transition placeholder:text-muted hover:border-terracotta/60 hover:bg-cream focus:border-terracotta focus:bg-cream"
              />
            </form>
            {level && newLane.trim() && parents.length > 0 && (
              <label className="card-tactile block rounded-2xl px-3 py-2 text-xs text-bark">
                Sits in{" "}
                <select value={newInId} onChange={(e) => setNewIn(e.target.value)} className="field rounded-lg px-2 py-1 text-xs text-bark">
                  {parents.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
                <span className="mt-1 block text-muted">Its cards show there on {aboveName === "All" ? "All" : `${aboveName} and All`}. Press Enter to add it.</span>
              </label>
            )}
            {level && (board.some((l) => l.hidden) || !isEmptyCustom(custom[level])) && (
              <div className="card-tactile space-y-1.5 rounded-2xl px-3 py-2 text-xs text-bark">
                {board.some((l) => l.hidden) && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-muted">Hidden here:</span>
                    {board
                      .filter((l) => l.hidden)
                      .map((l) => (
                        <button key={l.id} onClick={() => setHiddenHere(l.id, false)} className="btn btn-add" title="Show it on this board again">
                          + {l.name}
                        </button>
                      ))}
                  </div>
                )}
                {!isEmptyCustom(custom[level]) && (
                  <button
                    onClick={() => editCustom(() => EMPTY_CUSTOM)}
                    className="btn"
                    title={`Undo the names, order and hiding set here. Statuses added here stay.`}
                  >
                    Follow {aboveName} again
                  </button>
                )}
              </div>
            )}
            {shownLanes.length === 0 && (
              <p className="card-tactile animate-rise rounded-2xl px-3 py-2 text-xs leading-relaxed text-bark">
                <ThemeIcon icon={look.icons.hint} size={16} className="mr-1" />
                {level
                  ? `Add statuses on ${aboveName} first: they flow down to here.`
                  : "Add statuses for your work to move through, for example Not started, Active, Waiting and Done, then drag emails into them."}
              </p>
            )}
            {!level && <LaneTemplates
              templates={templates}
              hasLanes={lanes.length > 0}
              onUse={async (t) => {
                await save(async () => {
                  const added = await applyLaneTemplate(workspace.id, t.lanes);
                  setLanes((prev) => [...prev, ...added]);
                }, () => {});
              }}
              onSave={async (name) => {
                await save(async () => {
                  const t = await saveLaneTemplate(name, board.map((l) => ({ name: l.name, reopenOnReply: l.reopenOnReply, finished: l.finished })));
                  setTemplates((prev) => [...prev, t]);
                }, () => {});
              }}
              onDelete={async (t) => {
                setTemplates((prev) => prev.filter((x) => x.id !== t.id));
                await save(() => deleteLaneTemplate(t.id), () => setTemplates((prev) => [...prev, t]));
              }}
            />}
          </div>
          </>
          )}
        </section>
        )}
        </div>
        {!wide && (
          <section
            id="col-side"
            aria-label="Today"
            className="paper w-[calc(100vw-1.5rem)] shrink-0 snap-start overflow-y-auto border-l border-line-strong md:hidden"
          >
            {sidePanel}
          </section>
        )}
        </div>

      </div>
      {wide && sideOpen && (
        <aside
          data-side-panel
          aria-label="Today"
          className="paper relative z-10 flex min-h-0 shrink-0 flex-col border-l border-line-strong shadow-(--elev-dock) max-md:hidden md:w-[var(--w)] md:max-w-[50%]"
          style={widthVar(sideWidth.width)}
        >
          <ResizeHandle edge="left" width={sideWidth.width} onResize={sideWidth.setWidth} onDone={sideWidth.save} onReset={sideWidth.reset} label="Resize side panel" />
          <div className="min-h-0 flex-1 overflow-y-auto">{sidePanel}</div>
        </aside>
      )}
      </div>

      {activeId && <DropBar done={canFinish} />}
      {undo && !activeId && (
        <div
          role="status"
          className="card-tactile fixed inset-x-4 bottom-4 z-40 mx-auto flex max-w-md items-center gap-3 rounded-2xl px-3 py-2 text-sm text-bark"
        >
          <span className="min-w-0 flex-1 truncate">{undo.text}</span>
          <button onClick={undo.run} className="btn">
            Undo
          </button>
          <button onClick={() => setUndo(null)} className="btn btn-icon" aria-label="Dismiss">
            <span className="glyph">✕</span>
          </button>
        </div>
      )}
      {saveError && (
        <div
          role="alert"
          className="card-tactile fixed inset-x-4 bottom-4 z-40 mx-auto flex max-w-md items-start gap-2 rounded-2xl px-3 py-2 text-sm text-red-700"
        >
          <span className="flex-1">{saveError}</span>
          <button onClick={() => setSaveError("")} className="btn btn-icon" aria-label="Dismiss">
            <span className="glyph">✕</span>
          </button>
        </div>
      )}

      <Bursts />
      <DragOverlay dropAnimation={null} style={fromDock ? { width: dockCardWidth, height: "auto" } : undefined}>
        {activeEmail ? (
          // Over the sidebar it shrinks towards the pointer (no jump), so the labels show past it.
          <div
            // Over a label's heading it hangs below the pointer, so the name can be read.
            style={{ transformOrigin: `${grabAt.x}px ${grabAt.y}px`, translate: overHead ? `0 ${Math.round(grabAt.y * 0.7) + 24}px` : undefined }}
            // Out of the Inbox view it's see-through, so the lanes opening under it
            // (held on the Lanes tab) show where it's going.
            className={`transition-[transform,opacity] duration-200 ${overSide ? "scale-[0.7] opacity-80" : linkOver ? "scale-75 opacity-75" : listDrag ? "scale-90 opacity-60" : ""}`}
          >
            <CardFace email={activeEmail} hideLabelId={sourceLabelId} dragging />
          </div>
        ) : null}
      </DragOverlay>

      {chatCardLane && (
        <ChatImport
          chats={chats}
          labelId={lens?.labelId}
          onClose={() => setChatCardLane(null)}
          onDone={() => setChatCardLane(null)}
          makeCard={async (name, messages, title) => {
            const laneId = chatCardLane;
            const res = await chatToCard(workspace.id, laneId, name, messages, title, lens?.labelId);
            if (res.error || !res.card) return res.error ?? "Couldn't make the card.";
            const card = res.card;
            mergeEmails([card]);
            const now = new Date().toISOString();
            setLanes((prev) =>
              prev.map((l) => (l.id === laneId ? { ...l, threadIds: [...l.threadIds, card.threadId], since: { ...l.since, [card.threadId]: now } } : l)),
            );
            acted.current = Date.now();
            void fetchChats().then(setChats, () => {});
            return undefined;
          }}
        />
      )}
      {importFor !== null && (
        <ChatImport
          chats={chats}
          initialChat={importFor || undefined}
          labelId={lens?.labelId}
          onClose={() => setImportFor(null)}
          onDone={(chatId, note) => {
            setImportFor(null);
            setChatNote(note);
            setOpenChatId(chatId);
            void fetchChats().then(setChats, () => {});
          }}
        />
      )}
      {openChatId && chats.find((c) => c.id === openChatId) && (
        <ChatPanel
          key={openChatId}
          chat={chats.find((c) => c.id === openChatId)!}
          note={chatNote}
          cards={cardChoices.map((c) => ({ threadId: c.threadId, title: c.title, status: c.status }))}
          onClose={() => setOpenChatId(null)}
          onChanged={reloadChats}
          onImport={() => setImportFor(chats.find((c) => c.id === openChatId)?.name ?? "")}
          onOpenCard={(cardId) => {
            setOpenChatId(null);
            openAny(cardId);
          }}
          onNewCard={async (ids, title) => {
            const res = await messagesToCard(workspace.id, ids, title, lens?.labelId);
            if (res.error || !res.card) return res.error ?? "Couldn't make the card.";
            const card = res.card;
            mergeEmails([card]);
            // A new card starts in triage, like new mail.
            setUnsorted((prev) => [card.threadId, ...prev.filter((t) => t !== card.threadId)]);
            acted.current = Date.now();
            return undefined;
          }}
          onAddToCard={async (cardId, ids) => {
            const e = emails[cardId];
            const res = await addMessagesToCard(cardId, ids, e && !e.local ? snapshotOf(e) : undefined);
            if (res.error || !res.card) return res.error ?? "Couldn't add them to the card.";
            // Only its messages: the board's copy of the rest is fresher (labels from Gmail, unread).
            const messages = res.card.messages;
            setEmails((prev) => ({ ...prev, [cardId]: prev[cardId] ? { ...prev[cardId], messages } : res.card! }));
            return undefined;
          }}
        />
      )}
      {fileAsk && (
        <FileUnder
          count={fileAsk.length}
          archiving={askArchive}
          onPick={async (label) => {
            const err = await fileUnder(fileAsk, label);
            if (!err) setAskArchive(false);
            return err;
          }}
          onClose={() => {
            settleWaitingFile(null, false);
            setFileAsk(null);
            setAskArchive(false);
          }}
        />
      )}
      {/* After the label picker, when a drop asks for both. */}
      {waitAsk && !labelAsk && !fileAsk && emails[waitAsk.id] && (
        <WaitingOnDialog key={waitAsk.id} email={emails[waitAsk.id]} moved={waitAsk.moved} onSave={(c) => saveWaiting(waitAsk.id, c)} onClose={closeWaitAsk} />
      )}
      {labelAsk && (
        <FileUnder
          count={labelAsk.length}
          labelOnly
          suggest={labelHint?.suggest}
          startLevel={labelHint?.level}
          applied={labelAsk.length === 1 && emails[labelAsk[0]] ? cardLabelIds(emails[labelAsk[0]]).filter((id) => id.startsWith("Label_")) : []}
          onRemove={labelAsk.length === 1 ? (id) => removeLabelFrom(labelAsk[0], id) : undefined}
          onPick={(label) => fileUnder(labelAsk, label, false)}
          onClose={() => {
            setLabelAsk(null);
            setLabelHint(null);
          }}
        />
      )}
    </DndContext>
    </CardBoardContext.Provider>
  );
}

// ---------- lanes ----------

function Lane({
  lane,
  emails,
  labelId,
  isFirst,
  isLast,
  inherited,
  aboveName,
  insideName,
  onShow,
  onMove,
  onRename,
  onDelete,
  onFinishedChange,
  onOpen,
  rows,
  over,
  showEmptyRows,
  rowsRelabel,
  takesLabel,
  rowOf,
  sections,
  sectionOfCard,
  dragging,
  onAddSection,
  onRenameSection,
  onDeleteSection,
  isOwnSection,
  cheer,
  onArchive,
  onRestoreArchived,
  cardCount,
  onNew,
  onFromWhatsApp,
  width,
  laneCount,
  colors,
  icon,
}: {
  lane: BoardLane;
  emails: Record<string, BoardEmail>;
  labelId: string;
  isFirst: boolean;
  isLast: boolean;
  inherited: boolean; // it flows down from the board above: changes are for this label
  aboveName: string;
  insideName: string | null; // added by this label: the status it sits in above
  onShow: () => void; // hidden here, but still holding cards: bring it back
  onMove: (dir: -1 | 1) => void;
  onRename: (name: string) => Promise<void>;
  onDelete: () => Promise<void>; // hides it, if inherited
  onFinishedChange: (on: boolean) => Promise<void>;
  onOpen: (threadId: string) => void;
  rows: Row[] | null;
  over: boolean; // a card is being dragged over it
  showEmptyRows: boolean; // empty sub-labels stay hidden except while a card is being dragged
  takesLabel: (labelId: string) => boolean; // the dragged card would gain this label from its heading
  rowsRelabel: boolean; // a card with no label is being dragged on All: dropped in a row, that row's label is offered first
  rowOf: (e: BoardEmail | undefined) => string;
  sections: BoardLane[]; // statuses sitting in this one: kinds of it (Waiting › Needs assessment)
  sectionOfCard: (threadId: string) => string; // the section a card is in, or this status's own id
  dragging: boolean; // a card is being dragged somewhere
  onAddSection: (name: string) => Promise<void>;
  onRenameSection: (section: BoardLane, name: string) => Promise<void>;
  onDeleteSection: (section: BoardLane) => Promise<void>; // hides it, if inherited
  isOwnSection: (section: BoardLane) => boolean;
  cheer: boolean; // its cards were just archived
  onArchive: (ids?: string[]) => void; // archive its cards, or just these (one row's): off the board, done
  onRestoreArchived: () => void; // its last archive back on the board
  cardCount: number; // cards really in it, not new mail shown at the top of the first list
  onNew: (title: string) => Promise<void>; // a new card with no email, in this status
  onFromWhatsApp: () => void; // a new card from pasted WhatsApp messages, in this status
  width: ReturnType<typeof useStoredWidth>;
  laneCount: number; // how many share the board's width
  colors: (typeof LANE_THEMES)[number];
  icon: string;
}) {
  const [adding, setAdding] = useState(false);
  const replies = lane.threadIds.filter((t) => emails[t]?.newReply).length;
  const [addingSection, setAddingSection] = useState(false);
  const { setNodeRef } = useDroppable({ id: `${LANE}${lane.id}` });
  const cell = {
    laneId: lane.id,
    sections,
    sectionOfCard,
    emails,
    labelId,
    onOpen,
    dragging,
    onRenameSection,
    onDeleteSection,
    isOwnSection,
  };
  return (
    <div
      id={`col-${lane.id}`}
      className={`lane animate-rise relative flex max-h-full shrink-0 snap-start flex-col overflow-visible rounded-3xl shadow-(--elev-sunken) ring-1 transition max-md:w-[calc(100vw-1.5rem)] md:w-[var(--w)] ${colors.box} ${
        over ? "lane-over shadow-lg" : ""
      }`}
      style={width.width ? widthVar(width.width) : fitWidth(laneCount)}
    >
      <div className={`mx-6 mt-0 h-1.5 rounded-b-full ${colors.bar}`} />
      <ResizeHandle width={width.width} onResize={width.setWidth} onDone={width.save} onReset={width.reset} label="Resize statuses" />
      <div className="group relative flex items-center gap-1 px-3 pt-2.5 pb-1">
        <ThemeIcon icon={icon} size={20} className="cursor-default text-lg hover:animate-wiggle" />
        <InlineEdit value={lane.name} onSave={onRename} className={`font-display text-base font-semibold ${colors.text}`} />
        <span key={lane.threadIds.length} className={`animate-pop rounded-full px-2 text-[0.6875rem] font-bold text-cream ${colors.count}`}>
          {lane.threadIds.length}
        </span>
        {replies > 0 && (
          <span className="rounded-full bg-info-ink px-2 text-[0.6875rem] font-bold whitespace-nowrap text-info-bg" title="Cards in this list with a new reply">
            ↩ {replies} new
          </span>
        )}
        {inherited && lane.name !== lane.inheritedName && (
          <button
            onClick={() => onRename(lane.inheritedName)}
            className="btn btn-icon"
            title={`Renamed here. ${aboveName} calls it “${lane.inheritedName}”: click to use that.`}
            aria-label={`Use the name ${lane.inheritedName}`}
          >
            <span className="glyph">✎</span>
          </button>
        )}
        {/* What can be done with the list, out of the way in its ⋮ menu (as on a Trello list). */}
        <div className="ml-auto">
          <KebabMenu
            label={`${lane.name}: list actions`}
            items={[
              { label: "Add a card", run: () => setAdding(true), tone: "add" as const },
              { label: "Add a section", run: () => setAddingSection(true), disabled: addingSection, hint: "A kind of this list, so cards say why without a task each time" },
              { label: "Move left", run: () => onMove(-1), disabled: isFirst },
              { label: "Move right", run: () => onMove(1), disabled: isLast },
              ...(!inherited && !lane.parentId
                ? [
                    {
                      label: "Cards here are done",
                      checked: lane.finished,
                      run: () => onFinishedChange(!lane.finished),
                      hint: "Cards in this list count as done (on the calendar and in Archive)",
                    },
                  ]
                : []),
              {
                label: lane.threadIds.length ? `Archive all (${lane.threadIds.length})` : "Archive all",
                run: () => onArchive(),
                tone: "file" as const,
                disabled: lane.threadIds.length === 0,
                confirm: `Archive ${lane.threadIds.length} email${lane.threadIds.length === 1 ? "" : "s"}?`,
                hint:
                  cardCount < lane.threadIds.length
                    ? "Cards come off the board (kept in Archive); new mail is archived in Gmail, out of the Inbox"
                    : "Off the board and counted as done. They're kept in Archive.",
              },
              {
                label: "Bring back last archived",
                run: onRestoreArchived,
                tone: "add" as const,
                hint: "The cards this list's last archive took off the board, back where they were",
              },
              ...(lane.hidden
                ? []
                : [
                    inherited
                      ? { label: "Hide on this board", run: onDelete, tone: "warn" as const, confirm: "Hide it here?" }
                      : {
                          label: "Delete list",
                          run: onDelete,
                          tone: "danger" as const,
                          confirm: "Delete it? Cards go back to triage",
                        },
                  ]),
            ]}
          />
        </div>
      </div>
      {(insideName || lane.hidden) && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 pb-1.5">
          {insideName && (
            <span className="truncate text-xs text-muted" title={`Only on this label and its sub-labels. On ${aboveName} its cards show in ${insideName}.`}>
              in {insideName}
            </span>
          )}
          {lane.hidden && (
            <button onClick={onShow} className="btn" title="Hidden on this board: it goes once its cards move on. Click to keep it.">
              Hidden: keep
            </button>
          )}
        </div>
      )}
      <div ref={setNodeRef} data-lane-cards className={`flex min-h-24 flex-1 flex-col gap-2.5 overflow-y-auto px-2.5 pb-2.5 ${over && (!rows || !rowsRelabel) ? "rounded-2xl bg-cream/50" : ""}`}>
        {cheer && lane.threadIds.length === 0 && (
          <p key="cheer" className="animate-pop rounded-2xl border-2 border-moss/50 bg-ok-bg px-3 py-4 text-center text-xs font-bold text-ok-ink">
            <span className="animate-wiggle mr-1 inline-block">✓</span> Archived: they&apos;re in Archive
          </p>
        )}
        {rows ? (
          // Empty ones go last, so showing them doesn't push the cards down.
          [...rows]
            .sort(
              (a, b) =>
                Number(!lane.threadIds.some((t) => rowOf(emails[t]) === a.key)) - Number(!lane.threadIds.some((t) => rowOf(emails[t]) === b.key)),
            )
            .map((r) => {
            const ids = lane.threadIds.filter((t) => rowOf(emails[t]) === r.key);
            const takes = !!r.labelId && takesLabel(r.labelId);
            if (!ids.length && !(showEmptyRows && (rowsRelabel || takes))) return null;
            return <RowGroup key={r.key} row={r} threadIds={ids} cell={cell} showEmpty={showEmptyRows && rowsRelabel} target={rowsRelabel} takes={takes} onArchive={() => onArchive(ids)} />;
          })
        ) : (
          <Cell {...cell} threadIds={lane.threadIds} showEmpty />
        )}
      </div>
      <div className="space-y-2 px-2.5 pb-2.5">
        {addingSection && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const input = e.currentTarget.elements.namedItem("section") as HTMLInputElement;
              await onAddSection(input.value);
              setAddingSection(false);
            }}
            className="flex gap-1.5"
          >
            <input
              name="section"
              autoFocus
              placeholder={`A kind of ${lane.name}, e.g. Needs assessment`}
              onKeyDown={(e) => e.key === "Escape" && setAddingSection(false)}
              className="field min-w-0 flex-1 rounded-lg px-2 py-1 text-xs"
            />
            <button type="submit" className="btn btn-add">
              Add
            </button>
          </form>
        )}
        {adding ? (
          <NewCardForm onCreate={onNew} onClose={() => setAdding(false)} />
        ) : (
          // Adding, with as little text as possible: a round + and a pick of what to add.
          <KebabMenu
            label={`Add to ${lane.name}`}
            glyph="add"
            round
            up
            items={[
              { label: "Card", run: () => setAdding(true), hint: "A new card with no email, in this list" },
              { label: "From WhatsApp", run: onFromWhatsApp, hint: "Paste WhatsApp messages: they become a new card in this list" },
              {
                label: "Section",
                run: () => setAddingSection(true),
                disabled: addingSection,
                hint: `A section in ${lane.name} for one kind of it (needs an appointment, being ignored…), so cards say why without a task each time`,
              },
            ]}
          />
        )}
      </div>
    </div>
  );
}

type CellProps = {
  laneId: string;
  sections: BoardLane[];
  sectionOfCard: (threadId: string) => string;
  emails: Record<string, BoardEmail>;
  labelId: string;
  onOpen: (threadId: string) => void;
  dragging: boolean;
  onRenameSection: (section: BoardLane, name: string) => Promise<void>;
  onDeleteSection: (section: BoardLane) => Promise<void>;
  isOwnSection: (section: BoardLane) => boolean;
};

// One row (sub-label) within a status. Dropping a card here gives it that sub-label.
// Where you are, in the middle above the board: "All", or a label's path with
// the parents quiet and the label itself strong, in its colour.
function BoardTitle({ path, color, customised }: { path: string | null; color?: string; customised: { from: string | null; changes: string[] } | null }) {
  const parts = path ? path.split("/") : ["All"];
  const last = parts.pop()!;
  return (
    <h1 className="flex min-w-0 items-center justify-center gap-2 font-display text-xl leading-tight text-ink" title={path ? path.split("/").join(" › ") : "All: every card, whatever its label"}>
      {path ? <LabelDot color={color} className="h-3.5 w-3.5" /> : <AllDot className="h-4 w-4" />}
      {parts.length > 0 && <span className="truncate text-base font-semibold text-muted">{parts.join(" › ")} ›</span>}
      <span className="truncate font-bold">{last}</span>
      {customised && (
        <a
          href="/settings"
          className="shrink-0 rounded-full border border-dashed border-line-strong bg-warn-bg px-2 py-0.5 font-sans text-[0.6875rem] font-semibold text-warn-ink hover:border-terracotta"
          title={`${customised.from ? `Follows ${customised.from}'s changes to the lists` : "This board changes the lists it gets from above"}: ${customised.changes.join("; ")}. Using a template on your board leaves these alone (see Settings).`}
        >
          {customised.from ? `Customised via ${customised.from}` : "Customised lists"}
        </a>
      )}
    </h1>
  );
}

// Along the bottom while a card is dragged: let go with nothing changed (Esc does
// the same), and Done where the columns aren't lists.
function DropBar({ done }: { done: boolean }) {
  const cancel = useDroppable({ id: CANCEL });
  const finish = useDroppable({ id: COL_DONE_BAR, disabled: !done });
  const box = "card-tactile flex h-14 min-w-0 items-center justify-center gap-2 rounded-2xl px-3 text-sm font-bold";
  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-md justify-center gap-2">
      <div ref={cancel.setNodeRef} data-drag-cancel className={`${box} flex-1 text-bark ${cancel.isOver ? "outline-3 outline-bark" : "outline-2 outline-bark/50 outline-dashed"}`}>
        <span className="glyph">✕</span> Drop here to cancel
        <kbd className="hidden rounded bg-bark/10 px-1.5 text-xs md:inline">Esc</kbd>
      </div>
      {done && (
        <div ref={finish.setNodeRef} data-drag-done className={`${box} w-28 shrink-0 text-ok-ink ${finish.isOver ? "outline-3 outline-moss" : "outline-2 outline-moss/60 outline-dashed"}`}>
          <span className="glyph">✓</span> Done
        </div>
      )}
    </div>
  );
}

function RowGroup({
  row,
  threadIds,
  cell,
  showEmpty,
  target,
  takes,
  onArchive,
}: {
  row: Row;
  threadIds: string[];
  cell: CellProps;
  showEmpty: boolean;
  target: boolean; // dropping anywhere in it counts, not just on its heading
  takes: boolean; // its heading would give the dragged card its label
  onArchive: () => void; // archive this row's cards in this list
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `${LANE}${cell.laneId}#${row.key}` });
  const { colorOf, colorOfPath } = useMail();
  const color = (row.labelId ? colorOf(row.labelId) : row.path ? colorOfPath(row.path) : undefined) || "var(--color-muted)";
  const head = useDroppable({ id: `${HEAD}${cell.laneId}#${row.key}`, disabled: !row.labelId });
  // Folded in every list at once (PAL put away while doing Personal), remembered in this browser.
  const [open, toggle] = useStoredFlag(`mte.rowOpen.${row.path || row.key}`, true);
  return (
    <div ref={setNodeRef} className={`space-y-2 rounded-2xl p-1 transition-colors ${isOver && target ? "bg-cream/60" : ""}`}>
      {/* A bar in the label's colour; it stays in sight while its cards scroll. */}
      <h4
        ref={head.setNodeRef}
        className={`${takes ? (head.isOver ? "outline-3 outline-terracotta" : "outline-2 outline-terracotta/60 outline-dashed") : ""} sticky top-0 z-10 flex items-center gap-2 rounded-lg border-l-[6px] px-2.5 py-1.5 font-display text-[0.9375rem] leading-tight font-bold text-ink shadow-sm`}
        style={{ borderColor: color, background: `color-mix(in srgb, ${color} 32%, var(--color-cream))` }}
      >
        {/* The arrow folds the row; its name goes into the label (a folder that isn't a label only folds). */}
        <button
          onClick={toggle}
          aria-expanded={open}
          aria-label={open ? `Fold ${row.name}` : `Show ${row.name}`}
          title={open ? `Fold ${row.name} away in every list` : `Show ${row.name}`}
          className={`flex min-w-0 items-center gap-1.5 py-0.5 text-left ${row.labelId ? "shrink-0 pr-1" : "flex-1"}`}
        >
          <span aria-hidden className="w-3 shrink-0 text-xs text-bark">
            <span className="glyph">{open ? "▾" : "▸"}</span>
          </span>
          {!row.labelId && (
            <span className="min-w-0 flex-1 truncate" title={row.path.split("/").join(" › ")}>
              {row.name}
            </span>
          )}
        </button>
        {row.labelId && (
          <span className="min-w-0 flex-1">
            <Link
              href={`/l/${encodeURIComponent(row.labelId)}`}
              className="inline-flex max-w-full items-center gap-1 hover:underline"
              title={`Open ${row.path.split("/").join(" › ")}`}
            >
              <span className="truncate">{row.name}</span>
              <span aria-hidden className="shrink-0 text-bark">›</span>
            </Link>
          </span>
        )}
        {takes ? (
          <span className={`shrink-0 rounded-full px-2 text-xs font-bold ${head.isOver ? "bg-terracotta text-cream" : "bg-cream text-bark"}`}>+</span>
        ) : (
          <span className="rounded-full bg-cream px-2 text-xs font-bold text-bark">{threadIds.length}</span>
        )}
        {/* Just this row's cards: archive them without touching the rest of the list. */}
        {threadIds.length > 0 && !takes && (
          <KebabMenu
            narrow
            label={`${row.name}: row actions`}
            items={[
              {
                label: `Archive these (${threadIds.length})`,
                run: onArchive,
                tone: "file" as const,
                confirm: `Archive ${threadIds.length} card${threadIds.length === 1 ? "" : "s"}?`,
                hint: "Off the board and counted as done. They're kept in Archive; Gmail is left alone.",
              },
            ]}
          />
        )}
      </h4>
      {/* Folded, it still takes a dropped card (shown again when unfolded). */}
      {open && (threadIds.length > 0 || target) && <Cell {...cell} threadIds={threadIds} rowKey={row.key} showEmpty={showEmpty} />}
      {open && target && threadIds.length === 0 && !cell.sections.length && <div className="h-8 rounded-xl border border-dashed border-line" />}
    </div>
  );
}

// A status's cards (in one row, if it has rows): its sections, one per kind,
// then the cards of no particular kind ("Other").
function Cell({ threadIds, rowKey, showEmpty, ...p }: CellProps & { threadIds: string[]; rowKey?: string; showEmpty: boolean }) {
  const general = threadIds.filter((t) => p.sectionOfCard(t) === p.laneId);
  const cards = (ids: string[]) => (
    <SortableContext items={ids.map((t) => `${T}${t}`)} strategy={noShift}>
      {ids.map((t) => (p.emails[t] ? <SortableEmail key={t} email={p.emails[t]} labelId={p.labelId} onOpen={() => p.onOpen(t)} /> : null))}
    </SortableContext>
  );
  if (!p.sections.length) return cards(general);
  return (
    <>
      {p.sections.map((x) => {
        const ids = threadIds.filter((t) => p.sectionOfCard(t) === x.id);
        // In a row, an empty section only shows while a card is dragged over the status.
        if (!ids.length && rowKey && !showEmpty) return null;
        return <SectionGroup key={x.id} section={x} ids={ids} rowKey={rowKey} cell={p}>{cards(ids)}</SectionGroup>;
      })}
      {(general.length > 0 || p.dragging) && (
        <div className="space-y-2">
          <h5 className="px-1 pt-1 text-[0.6875rem] font-bold tracking-wide text-muted uppercase">Other · {general.length}</h5>
          {cards(general)}
          {general.length === 0 && <div className="h-8 rounded-xl border border-dashed border-line" />}
        </div>
      )}
    </>
  );
}

// One kind of a status (Waiting › Needs assessment). Dropping a card here puts it
// in that kind, folded or not. Clicking its heading folds it (remembered).
function SectionGroup({ section, ids, rowKey, cell, children }: { section: BoardLane; ids: string[]; rowKey?: string; cell: CellProps; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: `${SEC}${section.id}${rowKey ? `#${rowKey}` : ""}` });
  const own = cell.isOwnSection(section);
  const [open, toggle] = useStoredFlag(`mte.sec.${section.id}`, true);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(section.name);
  const commit = () => {
    setRenaming(false);
    if (draft.trim() && draft.trim() !== section.name) void cell.onRenameSection(section, draft.trim());
    else setDraft(section.name);
  };
  return (
    <div ref={setNodeRef} className={`space-y-2 rounded-xl border border-dashed p-1.5 transition-colors ${isOver ? "border-terracotta bg-cream/70" : "border-line-strong"}`}>
      <h5
        className="group/sec flex cursor-pointer items-center gap-1.5 px-1 text-xs font-bold text-bark"
        onClick={() => !renaming && toggle()}
        title={open ? "Fold this section" : "Show this section"}
      >
        <span className="text-muted" aria-hidden>
          <Chevron open={open} />
        </span>
        {renaming ? (
          <input
            autoFocus
            value={draft}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") {
                setDraft(section.name);
                setRenaming(false);
              }
            }}
            className="field min-w-0 flex-1 rounded-md px-1.5 py-0.5 text-xs"
          />
        ) : (
          <button aria-expanded={open} className="min-w-0 truncate text-left hover:text-terracotta">
            {section.name}
          </button>
        )}
        <span className="rounded-full bg-cream px-1.5 text-[0.6875rem] text-muted">{ids.length}</span>
        <span className="ml-auto flex items-center gap-0.5 opacity-0 transition group-focus-within/sec:opacity-100 group-hover/sec:opacity-100" onClick={(e) => e.stopPropagation()}>
          <button onClick={() => setRenaming(true)} className="btn btn-icon" title="Rename" aria-label={`Rename ${section.name}`}>
            <span className="glyph">✎</span>
          </button>
          <ConfirmButton label="✕" confirmLabel={own ? "Remove section?" : "Hide here?"} tone={own ? "danger" : "warn"} onConfirm={() => cell.onDeleteSection(section)} small />
        </span>
      </h5>
      {open && children}
      {ids.length === 0 && cell.dragging && <div className="h-8 rounded-lg border border-dashed border-line" />}
      {!open && cell.dragging && ids.length > 0 && <div className="h-6 rounded-lg border border-dashed border-line" />}
    </div>
  );
}

function SortableEmail({ email, labelId, onOpen }: { email: BoardEmail; labelId: string; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: `${T}${email.threadId}` });
  const board = useContext(CardBoardContext);
  const linkHere = board?.linkOver === email.threadId;
  return (
    <div
      ref={setNodeRef}
      data-card={email.threadId}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...attributes}
      {...listeners}
      onClick={onOpen}
      onDoubleClick={() => board?.gmail(email.threadId)}
      className={`relative touch-manipulation ${isDragging ? "opacity-30" : ""}`}
    >
      <div className={board?.justLinked === email.threadId ? "animate-pop" : ""}>
        <CardFace email={email} hideLabelId={labelId} />
      </div>
      {board?.dropLine?.id === email.threadId && (
        <span aria-hidden className={`pointer-events-none absolute inset-x-1 z-20 h-1 rounded-full bg-terracotta ${board.dropLine.after ? "-bottom-[7px]" : "-top-[7px]"}`} />
      )}
      {linkHere && (
        <div className="animate-fade-in pointer-events-none absolute inset-0 z-20 rounded-2xl bg-accent-soft/40 ring-4 ring-terracotta">
          <span className="absolute -bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-terracotta px-2.5 py-0.5 text-xs font-bold whitespace-nowrap text-cream shadow-md">Link into this card</span>
        </div>
      )}
    </div>
  );
}

// Start a board from a set of lanes, or keep this board's lanes for next time.
function LaneTemplates({
  templates,
  hasLanes,
  onUse,
  onSave,
  onDelete,
}: {
  templates: LaneTemplateDTO[];
  hasLanes: boolean;
  onUse: (t: LaneTemplateDTO) => Promise<void>;
  onSave: (name: string) => Promise<void>;
  onDelete: (t: LaneTemplateDTO) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    await fn();
    setBusy(false);
  };
  const showList = !hasLanes || open;

  return (
    <div className="space-y-1.5 text-xs">
      {hasLanes && (
        <div className="flex flex-wrap gap-1.5 px-1">
          <button onClick={() => setOpen((v) => !v)} className={`btn ${open ? "" : "btn-add"}`}>
            {open ? "Hide templates" : "Add statuses from a template"}
          </button>
          {naming === null && (
            <button onClick={() => setNaming("")} className="btn btn-add">
              Save as template
            </button>
          )}
        </div>
      )}
      {naming !== null && (
        <form
          className="flex gap-1.5"
          onSubmit={async (e) => {
            e.preventDefault();
            await run(() => onSave(naming));
            setNaming(null);
          }}
        >
          <input
            autoFocus
            value={naming}
            disabled={busy}
            onChange={(e) => setNaming(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setNaming(null)}
            placeholder="Template name"
            className="field min-w-0 flex-1 rounded-xl px-2 py-1"
          />
          <button disabled={busy || !naming.trim()} className="btn-press rounded-xl btn-add px-2.5 font-bold disabled:opacity-50">
            Save
          </button>
        </form>
      )}
      {showList && (
        <div className="space-y-1.5">
          {!hasLanes && <p className="px-1 font-semibold text-muted">Or start from a template:</p>}
          {templates.map((t) => (
            <div key={t.id} className="card-tactile flex items-start gap-2 rounded-xl px-2.5 py-1.5">
              <button disabled={busy} onClick={() => run(() => onUse(t))} className="min-w-0 flex-1 text-left disabled:opacity-50">
                <span className="block font-semibold text-walnut">{t.name}</span>
                <span className="block truncate text-muted">
                  {t.lanes.map((l) => l.name).join(" · ")}
                </span>
              </button>
              <ConfirmButton label="✕" confirmLabel="Delete?" onConfirm={() => onDelete(t)} small />
            </div>
          ))}
          <a href="/settings" className="block px-1 text-muted underline hover:text-terracotta">
            Edit templates in Settings
          </a>
        </div>
      )}
    </div>
  );
}

// Phones show one column at a time; these tabs jump between them.
// Lanes (statuses side by side, mail to triage under them), Calendar (cards on the
// day their next action is due) or Inbox (everything under the label).
function ViewSwitch({ view, onView, small }: { view: BoardView; onView: (v: BoardView) => void; small?: boolean }) {
  // Mail dragged from the Inbox view onto Lanes: held there the lanes open, to drop it in a status.
  const { setNodeRef, isOver } = useDroppable({ id: `${VIEW_DROP}${small ? ":small" : ""}` });
  return (
    <div role="group" aria-label="Board view" className="inline-flex shrink-0 gap-0.5 rounded-full border border-line-strong bg-oat p-0.5">
      {VIEWS.map((v) => (
        <button
          key={v.id}
          ref={v.id === "lanes" ? setNodeRef : undefined}
          onClick={() => onView(v.id)}
          aria-pressed={view === v.id}
          title={v.id === "lanes" && view !== "lanes" ? "Drag mail here: hold to open the lanes and drop it in a status, or let go for the first one" : undefined}
          className={`rounded-full font-semibold whitespace-nowrap transition ${small ? "px-2.5 py-0.5 text-xs" : "px-3 py-0.5 text-sm"} ${
            v.id === "lanes" && isOver
              ? "bg-accent-soft text-accent-ink ring-2 ring-terracotta"
              : view === v.id
                ? "bg-cream text-walnut shadow-sm ring-1 ring-line-strong"
                : "bg-row text-bark hover:text-terracotta"
          }`}
        >
          {v.name}
        </button>
      ))}
    </div>
  );
}

function ColumnTabs({
  columns,
  view,
  onView,
}: {
  columns: { id: string; name: string; count: number | null }[];
  view: BoardView;
  onView: (v: BoardView) => void;
}) {
  return (
    <nav className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-line bg-cream px-2 py-1.5 [scrollbar-width:none] md:hidden" aria-label="Columns">
      <ViewSwitch view={view} onView={onView} small />
      {columns.map((c) => (
        <button
          key={c.id}
          onClick={() => document.getElementById(`col-${c.id}`)?.scrollIntoView({ behavior: "smooth", inline: "start", block: "nearest" })}
          className="btn-press shrink-0 rounded-full bg-oat px-3 py-0.5 text-sm font-semibold whitespace-nowrap text-bark"
        >
          {c.name}
          {c.count !== null && <span className="ml-1 text-muted">{c.count}</span>}
        </button>
      ))}
    </nav>
  );
}


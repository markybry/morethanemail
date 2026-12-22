"use client";

import { createContext, useContext, type CSSProperties } from "react";
import { LabelEdge } from "./LabelEdge";
import type { BoardEmail } from "@/lib/types";
import { dueLabel, isOverdue, senderName, shortDate, shortDay, timeAgo } from "@/lib/format";
import { ME } from "@/lib/owners";
import { useMail } from "./MailContext";
import { useTheme } from "./ThemeContext";
import { cardLabelIds, gmailLinkOf, latestThread, nextAction, senderAddress } from "@/lib/cards";
import { LabelDot } from "./LabelDot";
import { GmailIcon } from "./GmailIcon";

// What the board offers its cards: ticking off next actions without opening
// the card, and how long the card has sat in its status.
export type DropLine = { id: string; after: boolean } | null; // beside this card
export type CardAge = { text: string; stale: boolean; since: string }; // since: when it went into its status

// A card left alone (not moved, nothing new on it) yellows like paper on a desk:
// from 2 days untouched, fully by 2 weeks, when it picks up a coffee ring too.
const AGE_FROM_DAYS = 2;
const AGE_FULL_DAYS = 14;
function agedLook(sinceMoved: string, lastChange: string) {
  const quiet = (Date.now() - Math.max(Date.parse(sinceMoved), Date.parse(lastChange))) / 86_400_000;
  if (!(quiet >= AGE_FROM_DAYS)) return null;
  const days = Math.floor(quiet);
  return {
    // Quick to show at first, then slower: a few days already reads as yellowed.
    level: Math.min(1, (quiet - AGE_FROM_DAYS + 1) / (AGE_FULL_DAYS - AGE_FROM_DAYS + 1)) ** 0.6,
    old: quiet >= AGE_FULL_DAYS,
    hint: `Untouched for ${days} days`,
  };
}
export const CardBoardContext = createContext<{
  toggleTask: (cardId: string, taskId: string, done: boolean) => void;
  ageOf: (threadId: string) => CardAge | null;
  askWaiting: (threadId: string) => void; // open "Who are you waiting on?" for the card
  subStatus: (threadId: string) => string | null; // the sub-label's own status it's in, when shown in the wider one
  linkOver: string | null; // the card a dragged one would be linked into, if let go now
  dropLine: DropLine; // where it would be placed, if let go now
  justLinked: string | null; // the card one just went into
  // On a phone, cards are filed with a menu rather than by dragging.
  statuses: { id: string; name: string }[];
  statusOf: (threadId: string) => string | null;
  moveTo: (threadId: string, statusId: string | null) => void;
  label: (threadId: string) => void; // add a label, without filing
  remove: (threadId: string) => void; // to Gmail's Trash
  gmail: (threadId: string) => void; // a double-click: straight to the email in Gmail
  acknowledge: (threadId: string) => void; // its new reply or New mark dealt with, without moving it
  proposalsFor: (threadId: string) => number; // changes agents proposed on it, waiting for the user
} | null>(null);

const LATEST_SHOWN = 3;

// On a card's New or replied band: dealt with, without moving it or answering.
// Reading the card doesn't clear the band; this, a move, or a reply does.
function AckButton({ onAck }: { onAck: () => void }) {
  return (
    <button
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onAck();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      className="-my-0.5 flex h-5 w-5 shrink-0 items-center justify-center self-center rounded-full bg-cream/90 text-[0.6875rem] font-extrabold text-ink shadow-sm hover:bg-cream"
      title="Got it: dealt with for now (the next reply marks it again)"
      aria-label="Acknowledge"
    >
      ✓
    </button>
  );
}

type Happening = { key: string; at: string; icon: string; who?: string; text: string; fresh?: boolean };

// What has happened on the card lately, newest first: the newest message in each
// of its threads (yours or theirs), notes, and what was done to it.
// lists: the board's list names now, to mark a move into one renamed or removed since.
function latestHappenings(email: BoardEmail, me: string, lists?: string[]): Happening[] {
  const mine = (from: string) => !!me && senderAddress(from) === me.toLowerCase();
  const out: Happening[] = [];
  if (!email.local)
    for (const t of email.threads)
      out.push({
        key: `m:${t.threadId}`,
        at: t.date,
        icon: mine(t.from) ? "↗" : "✉",
        who: mine(t.from) ? "You" : senderName(t.from),
        text: email.threads.length > 1 ? `${t.subject} — ${t.snippet}` : t.snippet,
        fresh: t.newReply,
      });
  for (const n of email.notes) out.push({ key: `n:${n.id}`, at: n.createdAt, icon: "✎", text: n.body });
  email.activity.forEach((a, i) => {
    const text = {
      moved: a.detail ? `Moved to ${a.detail}${lists && !lists.includes(a.detail) ? " (old list)" : ""}` : "Back to the Inbox",
      ticket: "Ticket created",
      task: `Next action added: ${a.detail}`,
      taskDone: `Done: ${a.detail}`,
      chased: `Chased ${a.detail}`,
      later: `Put off chasing: ${a.detail}`,
      replied: a.detail ? `Heard back from ${a.detail}` : "Heard back",
      thread: `Email added: ${a.detail}`,
      mcp: `${a.actor || "Agent"}: ${a.detail}`, // a change an agent made through MCP
      split: a.detail.charAt(0).toUpperCase() + a.detail.slice(1), // things moved to or from another card
      proposal: a.detail, // an agent's proposed change, approved or rejected
    }[a.kind];
    if (text) out.push({ key: `a:${i}`, at: a.at, icon: a.kind === "taskDone" ? "✓" : a.kind === "moved" ? "→" : "•", text });
  });
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

// A card on the board, in the first column or in a status. At a glance: what it
// is (title, and its summary or newest message) and what needs to happen next.
export function CardFace({
  email,
  hideLabelId,
  dragging,
  tall,
}: {
  email: BoardEmail;
  hideLabelId?: string;
  dragging?: boolean;
  tall?: boolean; // in the first column: more of the email shows, and room for the buttons
}) {
  const { labelNames, colorOf, me, isRead } = useMail();
  const unread = email.unread && !isRead(email.threadId);
  const compact = useTheme().density === "compact";
  const board = useContext(CardBoardContext);
  const toggleTask = board?.toggleTask;
  const age = board?.ageOf(email.threadId) ?? null;
  const sub = board?.subStatus(email.threadId) ?? null;
  const next = nextAction(email.tasks);
  const open = email.tasks.filter((t) => !t.done).length;
  const done = email.tasks.length - open;
  const summary = email.summary.trim();
  const gmail = gmailLinkOf(email);

  // Other labels on the email, most specific only ("Clients/Acme" implies "Clients").
  // The workspace's own label and its parents go without saying.
  const here = hideLabelId ? labelNames.get(hideLabelId) : undefined;
  const latest = latestThread(email);
  // The newest thread with a new reply: who wrote, when, and the start of it, in a
  // band across the top of the card (taken out of the latest happenings below).
  const fresh = email.local ? [] : email.threads.filter((t) => t.newReply);
  const reply = email.newReply ? (fresh[0] ?? latest) : null;
  // Tracked from the Inbox and not opened yet: needs a first look (a reply says so instead).
  const isNew = email.fresh && !reply && !dragging;
  const replyWho = reply ? (me && senderAddress(reply.from) === me.toLowerCase() ? "You" : senderName(reply.from)) : "";
  const listNames = board?.statuses.flatMap((x) => [x.name, x.name.split(" › ").pop() ?? x.name]);
  const happenings = latestHappenings(email, me, listNames).filter((h) => !reply || h.key !== `m:${reply.threadId}`);
  const lastChange = happenings[0]?.at ?? latest.date;
  const aged = age && !dragging ? agedLook(age.since, lastChange) : null;
  // Waiting for a reply: the newest message is the user's own. A mark on the
  // card, not a list: it goes when they answer, and the card never moves.
  const waiting = !email.local && !email.done && !!me && senderAddress(latest.from) === me.toLowerCase();
  const named = cardLabelIds(email)
    .map((id) => ({ id, name: labelNames.get(id) }))
    .filter((l): l is { id: string; name: string } => !!l.name && l.name !== here && !(here && here.startsWith(`${l.name}/`)));
  const chips = named
    .filter((l) => !named.some((o) => o.name.startsWith(`${l.name}/`)))
    .map((l) => ({ key: l.id, text: l.name.split("/").join(" › "), color: colorOf(l.id) }));

  return (
    <div
      data-aged={aged ? (aged.old ? "old" : "") : undefined}
      data-reply={reply ? "" : undefined}
      data-new={isNew ? "" : undefined}
      style={aged ? ({ "--age": aged.level.toFixed(2) } as CSSProperties) : undefined}
      title={aged?.hint}
      className={`card-tactile group/card animate-rise relative cursor-grab overflow-hidden rounded-2xl ${compact ? "p-2.5 pl-4" : "p-3 pl-4"} ${tall ? "min-h-28 md:pb-9" : ""} transition duration-200 hover:-translate-y-0.5 active:translate-y-px ${
        reply || isNew ? "" : age?.stale ? "ring-2 ring-bad-ink/40" : ""
      } ${dragging ? "w-68 rotate-2 cursor-grabbing" : ""}`}
    >
      <LabelEdge labelIds={cardLabelIds(email)} className="w-1.5 transition-all group-hover/card:w-2" />
      {isNew && (
        <div className={`${compact ? "-mx-2.5 -mt-2.5 mb-1.5 pr-2.5" : "-mx-3 -mt-3 mb-2 pr-3"} -ml-4 bg-terracotta py-1 pl-4 text-xs text-cream`}>
          <div className="flex items-baseline gap-1.5 font-bold">
            <span aria-hidden>★</span>
            <span className="min-w-0 flex-1 truncate">New from the Inbox</span>
            {age && (
              <span className="shrink-0 font-semibold opacity-80" title={`Tracked ${new Date(age.since).toLocaleString()}`}>
                {timeAgo(age.since)}
              </span>
            )}
            {board && <AckButton onAck={() => board.acknowledge(email.threadId)} />}
          </div>
        </div>
      )}
      {reply && (
        <div className={`${compact ? "-mx-2.5 -mt-2.5 mb-1.5 pr-2.5" : "-mx-3 -mt-3 mb-2 pr-3"} -ml-4 bg-info-ink py-1 pl-4 text-xs text-info-bg`}>
          <div className="flex items-baseline gap-1.5 font-bold">
            <span aria-hidden>↩</span>
            <span className="min-w-0 flex-1 truncate">
              {replyWho} replied{fresh.length > 1 ? ` · ${fresh.length} threads` : ""}
            </span>
            <span className="shrink-0 font-semibold opacity-80" title={new Date(reply.date).toLocaleString()}>
              {timeAgo(reply.date)}
            </span>
            {board && <AckButton onAck={() => board.acknowledge(email.threadId)} />}
          </div>
          {reply.snippet && <div className={`${compact ? "truncate" : "line-clamp-2"} leading-snug opacity-90`}>{reply.snippet}</div>}
        </div>
      )}
      <div className="flex items-baseline gap-2 text-xs">
        {unread && <span className="h-2 w-2 shrink-0 self-center rounded-full bg-terracotta" title="Unread in Gmail" />}
        <span className={`min-w-0 flex-1 truncate ${unread ? "font-bold text-walnut" : "text-bark"}`}>
          {email.local && email.threads.length <= 1 ? "✎ Ticket" : senderName(latest.from)}
        </span>
        {!!board?.proposalsFor(email.threadId) && (
          <span className="shrink-0 rounded-full bg-warn-bg px-1.5 font-bold text-warn-ink" title="An agent proposed a change: open the card to approve or reject it">
            ✋ {board.proposalsFor(email.threadId)}
          </span>
        )}
        {email.number !== null && (
          <span className="shrink-0 font-mono text-faint" title={`Card #${email.number}: refer to it by this, it never changes`}>
            #{email.number}
          </span>
        )}
        <span className="shrink-0 text-muted" title={`Last change ${new Date(lastChange).toLocaleString()}`}>
          {timeAgo(lastChange)}
        </span>
        {gmail && !dragging && (
          // Always there: one click to the email in Gmail (or double-click the card).
          <a
            href={gmail}
            target="_blank"
            rel="noreferrer"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            title="Open in Gmail (or double-click the card)"
            className="btn -my-1 shrink-0 px-1.5 py-0 text-[0.6875rem]"
          >
            <GmailIcon />Gmail
          </a>
        )}
      </div>
      <div
        className={`mt-0.5 text-sm leading-snug ${compact ? "line-clamp-2" : ""} ${unread ? "font-extrabold text-walnut" : "font-semibold text-ink"}`}
        title={compact ? summary || latest.snippet : undefined}
      >
        {email.title}
      </div>
      {!compact && summary && <div className="mt-0.5 line-clamp-3 text-xs text-bark">{summary}</div>}
      {(email.brief.waitingOn || email.brief.waitingUntil) && (
        // From the brief: who the ball is with, and till when.
        <div className="mt-1 truncate text-xs font-semibold text-info-ink" title={email.brief.waitingSince ? `Since ${new Date(email.brief.waitingSince).toLocaleDateString()}` : undefined}>
          ⏳ Waiting{email.brief.waitingOn ? ` on ${email.brief.waitingOn}` : ""}
          {email.brief.waitingUntil && <> until {new Date(email.brief.waitingUntil).toLocaleDateString([], { day: "numeric", month: "short" })}</>}
          {email.brief.waitingOn && email.brief.waitingSince && <span className="font-normal text-muted"> · {timeAgo(email.brief.waitingSince)}</span>}
          {email.brief.waitingOn !== ME && email.brief.chasedAt && <span className="font-normal text-muted"> · chased {shortDay(email.brief.chasedAt)}</span>}
        </div>
      )}
      {compact ? null : happenings.length > 0 ? (
        <ul className="mt-2 space-y-1 border-t border-dashed border-line pt-1.5">
          {happenings.slice(0, LATEST_SHOWN).map((h) => (
            <li key={h.key} className="flex items-start gap-1.5 text-xs leading-snug">
              <span className="w-3.5 shrink-0 text-center text-muted" aria-hidden>
                {h.icon}
              </span>
              <span className={`${tall && happenings.length === 1 ? "line-clamp-5" : "line-clamp-2"} min-w-0 flex-1 ${h.fresh ? "text-ink" : "text-bark"}`}>
                {h.who && <span className={`font-semibold ${h.fresh ? "text-walnut" : "text-ink"}`}>{h.who}: </span>}
                {h.text}
              </span>
              <span className="shrink-0 text-muted" title={new Date(h.at).toLocaleString()}>
                {shortDate(h.at)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        !summary && <div className={`mt-0.5 text-xs text-muted ${tall ? "line-clamp-4" : "truncate"}`}>{latest.snippet}</div>
      )}
      {chips.length > 0 && (
        // Labels always come before tasks: what it's about, then what to do.
        <div className={`flex flex-wrap text-xs ${compact ? "mt-1.5 gap-1 [&>span]:py-0 [&>span]:text-[0.6875rem]" : "mt-2 gap-1.5"}`}>
          {chips.slice(0, compact ? 2 : 3).map((c) => (
            <Badge key={c.key} tone="label">
              <LabelDot color={c.color} className="mr-1 h-2 w-2 align-middle" />
              {c.text}
            </Badge>
          ))}
        </div>
      )}
      {next && (
        // Keyed by task, so the one after it slides in when it's ticked off.
        <div key={next.id} className={`animate-slide-up flex items-start gap-1.5 text-xs leading-snug ${compact ? "mt-1.5" : "mt-2 border-t border-dashed border-line pt-1.5"}`}>
          {toggleTask ? (
            <input
              type="checkbox"
              checked={false}
              aria-label={`Done: ${next.title}`}
              // Tick it here without picking the card up or opening it; the next task on the list moves up.
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onChange={() => toggleTask(email.threadId, next.id, true)}
              className="mt-px h-3.5 w-3.5 shrink-0 cursor-pointer accent-moss"
            />
          ) : (
            <span className="text-muted">○</span>
          )}
          <span className={`min-w-0 flex-1 text-ink ${compact ? "truncate" : ""}`}>
            <span className="font-semibold text-muted">Next: </span>
            {next.title}
          </span>
          {next.dueDate && (
            <span className={`shrink-0 font-semibold ${isOverdue(next.dueDate, next.dueTime) ? "text-bad-ink" : "text-muted"}`}>
              {dueLabel(next.dueDate, next.dueTime)}
            </span>
          )}
        </div>
      )}
      {board && !dragging && (
        // Phone only: file or label without press-and-drag.
        <div className="mt-2 flex gap-1.5 md:hidden" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
          <select
            value={board.statusOf(email.threadId) ?? ""}
            onChange={(e) => board.moveTo(email.threadId, e.target.value || null)}
            className="field min-w-0 flex-1 rounded-lg px-2 py-1 text-xs text-bark"
            aria-label="Move to status"
          >
            <option value="">{board.statusOf(email.threadId) ? "Not in a status" : "Move to…"}</option>
            {board.statuses.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          {(
            <button onClick={() => board.label(email.threadId)} className="btn px-2.5 text-sm" title="Add a label (L, or point at the card and press L)" aria-label="Add a label">
              🏷️
            </button>
          )}
          {!email.hidden && !board.statusOf(email.threadId) && !email.local && (
            <button onClick={() => board.remove(email.threadId)} className="btn btn-danger px-2.5 text-sm" title="Delete: move to Gmail's Trash (#)" aria-label="Delete">
              ❌
            </button>
          )}
        </div>
      )}
      {(waiting || !!sub || !!age?.stale || email.threads.length > 1 || email.messages.length > 0 || email.tasks.length > 0) && (
        <div className={`flex flex-wrap text-xs ${compact ? "mt-1.5 gap-1 [&>span]:py-0 [&>span]:text-[0.6875rem]" : "mt-2 gap-1.5"}`}>
          {/* Waiting for a reply; once it's waited a week, how long, in red. */}
          {waiting && !age?.stale && <Badge tone="amber">⏳ Waiting for reply</Badge>}
          {age?.stale && <Badge tone="red">⏳ Waiting: {age.text}</Badge>}
          {sub && <Badge>▥ {sub}</Badge>}
          {email.threads.length > 1 && <Badge>✉ {email.threads.length}</Badge>}
          {email.messages.length > 0 && <Badge>💬 {email.messages.length}</Badge>}
          {email.tasks.length > 0 && (
            <Badge tone={done === email.tasks.length ? "green" : undefined}>
              {done === email.tasks.length ? "✓ All done" : `☑ ${done}/${email.tasks.length}`}
            </Badge>
          )}
        </div>
      )}
    </div>
  );
}

function Badge({ children, tone }: { children: React.ReactNode; tone?: "green" | "red" | "amber" | "blue" | "label" }) {
  const cls = {
    green: "bg-ok-bg text-ok-ink",
    red: "bg-bad-bg text-bad-ink",
    amber: "bg-warn-bg text-warn-ink",
    blue: "bg-accent-soft font-bold text-accent-ink",
    label: "border border-line bg-paper text-bark",
  }[tone ?? "label"];
  return <span className={`rounded-full px-2 py-0.5 font-semibold ${tone ? cls : "bg-info-bg text-info-ink"}`}>{children}</span>;
}

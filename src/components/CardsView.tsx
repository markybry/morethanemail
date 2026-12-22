"use client";

import { useContext, useMemo, useState } from "react";
import type { BoardEmail } from "@/lib/types";
import type { ChaseLog } from "@/lib/chaseSave";
import { cardLabelIds } from "@/lib/cards";
import { byPressing, cardState, groupLabel, STATES, type CardState, type Placed } from "@/lib/cardState";
import { dayOf } from "@/lib/day";
import { isMine } from "@/lib/owners";
import { useStoredFlag, useStoredText } from "@/lib/stored";
import { CardBoardContext, CardFace } from "./CardFace";
import { ChaseActions } from "./ChaseList";
import { LabelDot } from "./LabelDot";
import { useMail } from "./MailContext";
import { FoldHeader } from "./PanelToggle";

type GroupBy = "next" | "label" | "person";
const GROUPS: { id: GroupBy; name: string }[] = [
  { id: "next", name: "Next step" },
  { id: "label", name: "Label" },
  { id: "person", name: "Person" },
];
const TONE: Record<CardState, string> = {
  reply: "bg-info-bg text-info-ink",
  chase: "bg-bad-bg text-bad-ink",
  mine: "bg-ok-bg text-ok-ink",
  none: "bg-warn-bg text-warn-ink",
  theirs: "bg-oat text-bark",
  later: "bg-oat text-muted",
};
const stateName = (s: CardState) => STATES.find((x) => x.id === s)!.name;

type Group = { key: string; title: string; hint?: string; color?: string; cards: Placed[] };

// Every open card, sorted by itself from what's on it: whose move it is, then by
// date (see lib/cardState). Grouped by next step, label or person, and narrowed to
// one kind of next step. Nothing is dragged, and the lists aren't changed.
export function CardsView({ cards, lensName, onOpen, onChase }: { cards: BoardEmail[]; lensName: string | null; onOpen: (threadId: string) => void; onChase: (card: BoardEmail, log: ChaseLog) => void }) {
  const { myName, labels, labelNames, colorOf } = useMail();
  const [stored, setGroupBy] = useStoredText("mte.cards.group", "next");
  const groupBy = GROUPS.find((g) => g.id === stored)?.id ?? "next";
  const [only, setOnly] = useState<CardState | null>(null);

  const placed = useMemo(() => {
    const clock = { today: dayOf(new Date()), now: new Date(), myName };
    return cards.map((c) => cardState(c, clock)).sort(byPressing);
  }, [cards, myName]);
  const counts = new Map<CardState, number>();
  for (const p of placed) counts.set(p.state, (counts.get(p.state) ?? 0) + 1);
  // The last of a kind dealt with: back to all of them, not an empty page.
  const filter = only && counts.has(only) ? only : null;
  const shown = filter ? placed.filter((p) => p.state === filter) : placed;

  const groups = useMemo<Group[]>(() => {
    const out = new Map<string, Group>();
    const add = (key: string, p: Placed, make: () => Omit<Group, "key" | "cards">) => {
      if (!out.has(key)) out.set(key, { key, cards: [], ...make() });
      out.get(key)!.cards.push(p);
    };
    for (const p of shown) {
      if (groupBy === "next") {
        const s = STATES.find((x) => x.id === p.state)!;
        add(s.id, p, () => ({ title: s.name, hint: s.hint }));
      } else if (groupBy === "label") {
        // The user's own labels only (not Inbox, Starred).
        const names = cardLabelIds(p.card).flatMap((id) => (id.startsWith("Label_") && labelNames.get(id)) || []);
        const path = groupLabel(names, lensName);
        const within = lensName && path ? path.slice(lensName.length + 1) : path;
        add(path, p, () => ({
          title: within ? within.split("/").join(" › ") : lensName ? `Just ${lensName.split("/").pop()}` : "No label",
          color: path ? colorOf(labels.find((l) => l.name === path)?.id ?? "") : undefined,
        }));
      } else {
        const who = isMine(p.who, myName) ? "Me" : p.who || "Nobody yet";
        add(who.toLowerCase(), p, () => ({ title: who }));
      }
    }
    const all = [...out.values()];
    // Labels keep their place, to be found again; the rest are most pressing first.
    if (groupBy === "label") return all.sort((a, b) => Number(!a.key) - Number(!b.key) || a.key.localeCompare(b.key));
    if (groupBy === "person") return all.sort((a, b) => Number(b.key === "me") - Number(a.key === "me"));
    return all;
  }, [shown, groupBy, lensName, labelNames, labels, colorOf, myName]);

  return (
    <div className="min-h-0 min-w-0 flex-1 md:overflow-y-auto">
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div role="group" aria-label="Group by" className="flex items-center gap-1.5">
          <span className="text-xs font-semibold text-bark">Group by</span>
          {GROUPS.map((g) => (
            <button key={g.id} onClick={() => setGroupBy(g.id)} aria-pressed={groupBy === g.id} className={`btn ${groupBy === g.id ? "border-terracotta! bg-accent-soft! text-accent-ink!" : ""}`}>
              {g.name}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Show" className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-semibold text-bark">Show</span>
          <button onClick={() => setOnly(null)} aria-pressed={!filter} className={`btn ${!filter ? "border-terracotta! bg-accent-soft! text-accent-ink!" : ""}`}>
            All {placed.length}
          </button>
          {STATES.filter((s) => counts.has(s.id)).map((s) => (
            <button key={s.id} onClick={() => setOnly(filter === s.id ? null : s.id)} aria-pressed={filter === s.id} title={s.hint} className={`btn ${filter === s.id ? "border-terracotta! bg-accent-soft! text-accent-ink!" : ""}`}>
              {s.name} {counts.get(s.id)}
            </button>
          ))}
        </div>
      </div>
      {placed.length === 0 && <p className="paper rounded-2xl border border-line p-6 text-center text-bark">No open cards here.</p>}
      <div className="space-y-4">
        {groups.map((g) => (
          <CardGroup key={`${groupBy}:${g.key}`} id={`${groupBy}:${g.key}`} group={g} showState={groupBy !== "next"} onOpen={onOpen} onChase={onChase} />
        ))}
      </div>
    </div>
  );
}

function CardGroup({ id, group, showState, onOpen, onChase }: { id: string; group: Group; showState: boolean; onOpen: (threadId: string) => void; onChase: (card: BoardEmail, log: ChaseLog) => void }) {
  const [open, toggle] = useStoredFlag(`mte.cards.${id}`, true);
  return (
    <section aria-label={group.title} className="paper rounded-2xl border border-line p-3">
      <FoldHeader title={group.title} open={open} onToggle={toggle} hint={group.hint}>
        {group.color && <LabelDot color={group.color} className="h-2.5 w-2.5" />}
        <span className="text-xs font-semibold text-muted">{group.cards.length}</span>
      </FoldHeader>
      {open && (
        <ul className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(min(100%,19rem),1fr))] items-start gap-3">
          {group.cards.map((p) => (
            <CardItem key={p.card.threadId} placed={p} showState={showState} onOpen={onOpen} onChase={onChase} />
          ))}
        </ul>
      )}
    </section>
  );
}

// The card as it is in the lanes, with why it's here, and what can be done about it.
function CardItem({ placed: { card, state, why, who }, showState, onOpen, onChase }: { placed: Placed; showState: boolean; onOpen: (threadId: string) => void; onChase: (card: BoardEmail, log: ChaseLog) => void }) {
  const board = useContext(CardBoardContext);
  return (
    <li>
      <div
        data-card={card.threadId}
        role="button"
        tabIndex={0}
        aria-label={`Open ${card.title}`}
        onClick={() => onOpen(card.threadId)}
        onDoubleClick={() => board?.gmail(card.threadId)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
          e.preventDefault();
          onOpen(card.threadId);
        }}
        className="cursor-pointer rounded-2xl [&_.card-tactile]:cursor-pointer"
      >
        <CardFace email={card} />
      </div>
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

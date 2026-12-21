"use client";

import { useEffect, useRef, useState } from "react";
import { fetchCardHistory, type ProposalDTO } from "@/app/proposals";
import { senderName, timeAgo } from "@/lib/format";
import { Section } from "./ui";

export type Decide = (p: ProposalDTO, approve: boolean) => void;

// One proposed change: what, why, who asked, and Approve / Reject.
function Row({ p, onDecide, onOpen }: { p: ProposalDTO; onDecide: Decide; onOpen?: (cardId: string) => void }) {
  return (
    <li className="rounded-xl border border-line bg-row px-3 py-2">
      {onOpen && (
        <button onClick={() => onOpen(p.cardId)} className="block max-w-full truncate text-left text-xs font-semibold text-muted hover:text-terracotta">
          {p.cardNumber !== null && <span className="font-mono">#{p.cardNumber} </span>}
          {p.cardTitle}
        </button>
      )}
      <div className="text-sm font-semibold text-ink">{p.summary}</div>
      {p.reason && <div className="mt-0.5 text-xs text-bark">“{p.reason}”</div>}
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <span className="mr-auto text-xs text-muted" title={new Date(p.at).toLocaleString()}>
          {p.agent} · {timeAgo(p.at)}
        </span>
        <button onClick={() => onDecide(p, false)} className="btn btn-danger" title="Don't make this change">
          Reject
        </button>
        <button onClick={() => onDecide(p, true)} className="btn btn-add" title="Make this change now">
          ✓ Approve
        </button>
      </div>
    </li>
  );
}

// On the board: how many changes agents are waiting on you for, and the list.
// Changes proposed together show as one group, to approve or reject at once.
export function ProposalsButton({
  proposals,
  onDecide,
  onDecideAll,
  onOpen,
}: {
  proposals: ProposalDTO[];
  onDecide: Decide;
  onDecideAll: (ps: ProposalDTO[], approve: boolean) => void;
  onOpen: (cardId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  if (!proposals.length) return null;
  const groups: ProposalDTO[][] = [];
  for (const p of proposals) {
    const g = p.batchId ? groups.find((x) => x[0].batchId === p.batchId) : undefined;
    if (g) g.push(p);
    else groups.push([p]);
  }
  const openCard = (id: string) => {
    setOpen(false);
    onOpen(id);
  };
  return (
    <div ref={box} className="relative">
      <button onClick={() => setOpen((v) => !v)} aria-expanded={open} className="btn btn-warn font-bold" title="Changes agents have proposed, waiting for you">
        ✋ {proposals.length} to approve
      </button>
      {open && (
        <div className="paper animate-pop absolute top-full right-0 z-40 mt-1.5 max-h-[70vh] w-96 max-w-[90vw] overflow-y-auto rounded-2xl border border-line p-2 shadow-2xl">
          {proposals.length > 1 && (
            // Everything at once, in one tap.
            <div className="mb-2 flex items-center gap-1.5 border-b border-line px-1.5 pb-2">
              <span className="mr-auto text-xs font-semibold text-muted">{proposals.length} changes</span>
              <button onClick={() => onDecideAll(proposals, false)} className="btn btn-danger" title="Don't make any of them">
                Reject all
              </button>
              <button onClick={() => onDecideAll(proposals, true)} className="btn btn-add" title="Make every one of them now">
                ✓ Approve all {proposals.length}
              </button>
            </div>
          )}
          <ul className="space-y-2">
            {groups.map((g) =>
              g.length === 1 ? (
                <Row key={g[0].id} p={g[0]} onDecide={onDecide} onOpen={openCard} />
              ) : (
                <li key={g[0].batchId} className="rounded-2xl border border-line-strong p-1.5">
                  <div className="flex flex-wrap items-center gap-1.5 px-1.5 pb-1.5">
                    <span className="mr-auto text-xs font-semibold text-muted">
                      {g[0].agent} · {g.length} changes together
                    </span>
                    <button onClick={() => onDecideAll(g, false)} className="btn btn-danger" title="Don't make any of these">
                      Reject all
                    </button>
                    <button onClick={() => onDecideAll(g, true)} className="btn btn-add" title="Make all of these now">
                      ✓ Approve all
                    </button>
                  </div>
                  <ul className="space-y-1.5">
                    {g.map((p) => (
                      <Row key={p.id} p={p} onDecide={onDecide} onOpen={openCard} />
                    ))}
                  </ul>
                </li>
              ),
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

// In the card's panel, first: what agents want to change on this card.
export function CardProposals({ proposals, onDecide }: { proposals: ProposalDTO[]; onDecide: Decide }) {
  if (!proposals.length) return null;
  return (
    <Section id="proposals" title="Proposed changes" count={proposals.length}>
      <ul className="space-y-1.5">
        {proposals.map((p) => (
          <Row key={p.id} p={p} onDecide={onDecide} />
        ))}
      </ul>
    </Section>
  );
}

// What agents have done on the card, apart from its notes. Folded at first; it
// asks for the list only when opened (a folded section isn't loaded).
// What happened to the card, newest first: what you and agents did to it (made,
// moved, notes, tasks, changes through MCP) and when each email came in. Folded
// until wanted; asked for only when opened.
export function CardHistory({ cardId, emails }: { cardId: string; emails: { from: string; date: string; subject: string }[] }) {
  return (
    <Section id="history" title="History" defaultOpen={false}>
      <HistoryList cardId={cardId} emails={emails} />
    </Section>
  );
}

function HistoryList({ cardId, emails }: { cardId: string; emails: { from: string; date: string; subject: string }[] }) {
  const [rows, setRows] = useState<{ by: string; did: string; at: string }[] | null>(null);
  useEffect(() => {
    let live = true;
    void fetchCardHistory(cardId).then((r) => live && setRows(r), () => live && setRows([]));
    return () => {
      live = false;
    };
  }, [cardId]);
  if (!rows) return <p className="text-sm text-muted">Loading…</p>;
  const all = [
    ...rows.map((r) => ({ who: r.by === "you" ? "You" : r.by, agent: r.by !== "you", did: r.did, at: r.at })),
    ...emails.map((e) => ({ who: senderName(e.from), agent: false, did: `Email: ${e.subject}`, at: e.date })),
  ].sort((x, y) => y.at.localeCompare(x.at));
  if (!all.length) return <p className="text-sm text-muted">Nothing yet.</p>;
  return (
    <ol className="space-y-1.5 border-l-2 border-line pl-3">
      {all.map((r, i) => (
        <li key={i} className="relative text-sm">
          <span aria-hidden className={`absolute top-1.5 -left-[1.03rem] h-2 w-2 rounded-full ${r.agent ? "bg-terracotta" : "bg-line-strong"}`} />
          <span className="font-semibold text-walnut">{r.who}</span> <span className="text-ink">{r.did}</span>{" "}
          <span className="text-xs whitespace-nowrap text-muted" title={new Date(r.at).toLocaleString()}>
            · {timeAgo(r.at)}
          </span>
        </li>
      ))}
    </ol>
  );
}

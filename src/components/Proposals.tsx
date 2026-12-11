"use client";

import { useEffect, useRef, useState } from "react";
import type { ProposalDTO } from "@/app/proposals";
import { timeAgo } from "@/lib/format";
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
export function ProposalsButton({ proposals, onDecide, onOpen }: { proposals: ProposalDTO[]; onDecide: Decide; onOpen: (cardId: string) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  if (!proposals.length) return null;
  return (
    <div ref={box} className="relative">
      <button onClick={() => setOpen((v) => !v)} aria-expanded={open} className="btn btn-warn font-bold" title="Changes agents have proposed, waiting for you">
        ✋ {proposals.length} to approve
      </button>
      {open && (
        <div className="paper animate-pop absolute top-full right-0 z-40 mt-1.5 max-h-[70vh] w-96 max-w-[90vw] overflow-y-auto rounded-2xl border border-line p-2 shadow-2xl">
          <ul className="space-y-1.5">
            {proposals.map((p) => (
              <Row
                key={p.id}
                p={p}
                onDecide={onDecide}
                onOpen={(id) => {
                  setOpen(false);
                  onOpen(id);
                }}
              />
            ))}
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

"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/session";
import { applyChange, board, cardFor, cardHistory, note, type Change } from "@/lib/cardOps";
import { expireProposals } from "@/lib/staleProposals";
import { readRules, RULE_KINDS, type AgentRules, type Rule, type RuleKind } from "@/lib/agentRules";

// Changes agents proposed, waiting for the user: approve (it's made then, as the
// agent would have made it) or reject. Both are kept and noted on the card.

export type ProposalDTO = {
  id: string;
  cardId: string; // the card's threadId
  cardTitle: string;
  cardNumber: number | null;
  agent: string;
  action: string; // move, archive, link, add_label, remove_label, group, add_task, update_task, update_brief
  summary: string;
  reason: string;
  batchId: string | null; // proposed together with others in one call
  at: string;
};

export async function fetchProposals(): Promise<ProposalDTO[]> {
  const user = await requireUser();
  await expireProposals(user.id);
  const rows = await db.changeProposal.findMany({
    where: { userId: user.id, status: "pending" },
    orderBy: { createdAt: "asc" },
    take: 200,
    include: { email: { select: { threadId: true, title: true, subject: true, number: true } } },
  });
  return rows.map((r) => ({
    id: r.id,
    cardId: r.email.threadId,
    cardTitle: r.email.title || r.email.subject,
    cardNumber: r.email.number,
    agent: r.agent,
    action: String((r.change as { action?: unknown })?.action ?? ""),
    summary: r.summary,
    reason: r.reason,
    batchId: r.batchId,
    at: r.createdAt.toISOString(),
  }));
}

export async function decideProposal(id: string, approve: boolean): Promise<{ status: string; result?: string; error?: string }> {
  const user = await requireUser();
  const p = await db.changeProposal.findFirst({ where: { id, userId: user.id }, include: { email: { select: { threadId: true } } } });
  if (!p) return { status: "gone", error: "That proposal isn't there any more." };
  if (p.status !== "pending") return { status: p.status, result: p.result };
  const cardId = p.email.threadId;
  if (approve && (await expireProposals(user.id, { id })).size) {
    revalidatePath("/l", "layout");
    return { status: "expired", error: "the card has moved on since this was proposed, so it was set aside" };
  }
  if (!approve) {
    await db.changeProposal.update({ where: { id }, data: { status: "rejected", decidedAt: new Date() } });
    await note(user.id, cardId, `rejected ${p.agent}'s proposal: ${p.summary}`, "proposal");
    revalidatePath("/l", "layout");
    return { status: "rejected" };
  }
  const b = await board();
  const e = await cardFor(user.id, cardId);
  const done = typeof e === "string" ? { error: e } : await applyChange(b, e, p.change as Change, p.agent);
  const failed = "error" in done;
  await db.changeProposal.update({
    where: { id },
    data: { status: failed ? "failed" : "approved", result: failed ? done.error : done.did, decidedAt: new Date() },
  });
  await note(user.id, cardId, `${failed ? "couldn't make" : "approved"} ${p.agent}'s proposal: ${p.summary}`, "proposal");
  revalidatePath("/l", "layout");
  return failed ? { status: "failed", error: done.error } : { status: "approved", result: done.did };
}

// What agents have done on a card, newest first (for its Agent activity section).
export async function fetchCardHistory(cardId: string): Promise<{ by: string; did: string; at: string }[]> {
  const user = await requireUser();
  return cardHistory(user.id, cardId);
}

export async function fetchAgentRules(): Promise<AgentRules> {
  const user = await requireUser();
  return readRules(user.agentRules);
}

export async function setAgentRule(kind: RuleKind, rule: Rule): Promise<AgentRules> {
  const user = await requireUser();
  if (!RULE_KINDS.includes(kind) || (rule !== "propose" && rule !== "act")) throw new Error("Unknown setting");
  const next = { ...readRules(user.agentRules), [kind]: rule };
  await db.user.update({ where: { id: user.id }, data: { agentRules: next } });
  return next;
}

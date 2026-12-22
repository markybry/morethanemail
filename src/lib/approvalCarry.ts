import "server-only";
import { db } from "./db";
import { CHANGE_KIND, type RuleKind } from "./agentRules";

// "Ask me first" asks once: when the user approves one of an agent's proposals,
// that agent may make that kind of change straight away for a while. A bulk
// run (many cards moved, archived, relabelled or linked in a few minutes) goes
// back to proposals, so the user sees it before it happens.

export const CARRY_HOURS = 24;
export const BULK_CARDS = 5; // more cards than this in BULK_MINUTES is a bulk change
export const BULK_MINUTES = 10;

// The kinds that change where a card is or what it's filed under.
const STATE_KINDS: RuleKind[] = ["move", "merge", "archive", "relabel"];
// How the agent's own log (activity kind "mcp") words those changes.
const STATE_DID = ["moved to ", "archived", "label added: ", "label removed: ", "linked in: ", "split off: "];

// Whether the user approved a proposal of this kind from this agent recently.
async function approvedLately(userId: string, agent: string, kind: RuleKind, now: Date): Promise<boolean> {
  const rows = await db.changeProposal.findMany({
    where: { userId, agent, status: "approved", decidedAt: { gte: new Date(now.getTime() - CARRY_HOURS * 3_600_000) } },
    orderBy: { decidedAt: "desc" },
    take: 100,
    select: { change: true },
  });
  return rows.some((r) => {
    const action = (r.change as { action?: unknown } | null)?.action;
    return typeof action === "string" && action in CHANGE_KIND && CHANGE_KIND[action as keyof typeof CHANGE_KIND] === kind;
  });
}

// How many cards this agent changed the state of in the last few minutes.
async function recentStateCards(userId: string, agent: string, now: Date): Promise<number> {
  const rows = await db.activity.findMany({
    where: {
      userId,
      kind: "mcp",
      actor: agent,
      createdAt: { gte: new Date(now.getTime() - BULK_MINUTES * 60_000) },
      OR: STATE_DID.map((d) => ({ detail: { startsWith: d } })),
    },
    select: { emailId: true },
  });
  return new Set(rows.map((r) => r.emailId)).size;
}

// Why an agent was refused, to tell it: with the same tool allowed a moment
// earlier or later, a bare "needs approval" looks like a fault.
export async function whyNot(userId: string, agent: string, kind: RuleKind, now = new Date()): Promise<string> {
  if (!(await approvedLately(userId, agent, kind, now))) return `Settings has this at "Ask me first", and none was approved in the last ${CARRY_HOURS} hours`;
  return `it was approved lately, but you've changed ${BULK_CARDS} or more cards in the last ${BULK_MINUTES} minutes, so it's paused until that eases`;
}

// With the rule at "Ask me first": may the agent make this change anyway?
export async function carriesOver(userId: string, agent: string, kind: RuleKind, now = new Date()): Promise<boolean> {
  if (!(await approvedLately(userId, agent, kind, now))) return false;
  if (STATE_KINDS.includes(kind) && (await recentStateCards(userId, agent, now)) >= BULK_CARDS) return false;
  return true;
}

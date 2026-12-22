import "server-only";
import { db } from "./db";
import { note } from "./cardOps";

// A proposal to move, archive or link a card is about where the card was when it
// was made. Once the card has been moved, archived or linked since, approving it
// would undo that (a finished card pulled out of Done), so it's set aside.

const PLACE = ["move", "archive", "link"];

export const isPlaceChange = (change: unknown) => PLACE.includes(String((change as { action?: unknown } | null)?.action));

// Sets aside those that no longer hold, and gives their ids.
export async function expireProposals(userId: string, where: { id?: string; cardId?: string } = {}): Promise<Set<string>> {
  const rows = await db.changeProposal.findMany({
    where: { userId, status: "pending", ...(where.id ? { id: where.id } : {}), ...(where.cardId ? { email: { threadId: where.cardId } } : {}) },
    select: {
      id: true,
      change: true,
      summary: true,
      agent: true,
      createdAt: true,
      email: { select: { threadId: true, parentId: true, hiddenAt: true, placements: { select: { movedAt: true, archivedAt: true } } } },
    },
  });
  const gone = new Set<string>();
  for (const p of rows) {
    if (!isPlaceChange(p.change)) continue;
    const since = (d: Date | null | undefined) => !!d && d > p.createdAt;
    const { email } = p;
    if (!email.parentId && !since(email.hiddenAt) && !email.placements.some((x) => since(x.movedAt) || since(x.archivedAt))) continue;
    const why = email.parentId ? "the card has been linked into another since" : "the card has been moved or archived since";
    // Only if still pending: two pages may be looking at once.
    const { count } = await db.changeProposal.updateMany({ where: { id: p.id, status: "pending" }, data: { status: "expired", result: why, decidedAt: new Date() } });
    if (count) await note(userId, email.threadId, `set aside ${p.agent}'s proposal, out of date: ${p.summary}`, "proposal");
    gone.add(p.id);
  }
  return gone;
}

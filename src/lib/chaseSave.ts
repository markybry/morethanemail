import "server-only";
import { db } from "./db";
import { CHASE_DAYS } from "./chase";
import { dayOf, HOME_ZONE, plusDays } from "./day";
import { ME } from "./owners";

// What a chase changes on a card, for the page's buttons and log_chase alike.

export type ChaseState = { waitingOn: string; waitingSince: string | null; waitingUntil: string | null; chasedAt: string | null; chaseAt: string | null };
export type ChaseLog = {
  outcome: "chased" | "replied" | "later"; // later: not chased, but leave it until askAgain
  askAgain?: string | null; // YYYY-MM-DD; a week from today when not given
  who?: string; // who was chased, for the card's history
  how?: string; // "rang", "left a message": also for the history
};

const utcDay = (day: string) => new Date(`${day}T00:00:00Z`);

async function cardRow(userId: string, threadId: string) {
  const row = await db.email.findUnique({ where: { userId_threadId: { userId, threadId } }, select: { id: true, parentId: true } });
  if (!row) throw new Error(`No card ${threadId}.`);
  return db.email.findUniqueOrThrow({ where: { id: row.parentId ?? row.id } });
}

const stateOf = (c: { waitingOn: string; waitingSince: Date | null; waitingUntil: Date | null; chasedAt: Date | null; chaseAt: Date | null }): ChaseState => ({
  waitingOn: c.waitingOn,
  waitingSince: c.waitingSince?.toISOString() ?? null,
  waitingUntil: c.waitingUntil?.toISOString() ?? null,
  chasedAt: c.chasedAt?.toISOString() ?? null,
  chaseAt: c.chaseAt?.toISOString() ?? null,
});

// chased: still waiting, ask again on a day. The date it was waiting until is
// left as it was (it may be an appointment). replied: the ball is back with the
// user, so the wait ends; the card stays in its list, for the user to move.
export async function logChase(userId: string, threadId: string, log: ChaseLog, actor = "", now = new Date()): Promise<ChaseState> {
  const card = await cardRow(userId, threadId);
  const today = dayOf(now, HOME_ZONE);
  const again = log.askAgain || plusDays(today, CHASE_DAYS);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(again) || Number.isNaN(utcDay(again).getTime()) || utcDay(again).toISOString().slice(0, 10) !== again)
    throw new Error(`"${again}" isn't a date (use YYYY-MM-DD).`);
  if (log.outcome === "later" && !log.askAgain) throw new Error("Give the day to ask again.");
  if (again <= today) throw new Error("The day to ask again has to be after today.");
  const who = (log.who ?? card.waitingOn).trim();
  const how = log.how?.trim();
  const data =
    log.outcome === "replied"
      ? { waitingOn: ME, waitingSince: utcDay(today), waitingUntil: null, chasedAt: utcDay(today), chaseAt: utcDay(again) }
      : { ...(log.outcome === "chased" ? { chasedAt: utcDay(today) } : {}), chaseAt: utcDay(again) };
  const asks = `ask again ${utcDay(again).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}`;
  const detail = [log.outcome === "replied" ? who : log.outcome === "later" ? asks : [who, asks].filter(Boolean).join(", "), how].filter(Boolean).join(": ");
  const [saved] = await db.$transaction([
    db.email.update({ where: { id: card.id }, data }),
    db.activity.create({ data: { userId, emailId: card.id, kind: log.outcome, detail: detail.slice(0, 200), actor: actor.slice(0, 60) } }),
  ]);
  return stateOf(saved);
}

// Undo, straight after: the wait as it was, and the line in the history gone.
export async function restoreChase(userId: string, threadId: string, before: ChaseState): Promise<void> {
  const card = await cardRow(userId, threadId);
  const date = (v: string | null) => {
    const d = v ? new Date(v) : null;
    return d && !Number.isNaN(d.getTime()) ? d : null;
  };
  const last = await db.activity.findFirst({ where: { userId, emailId: card.id, kind: { in: ["chased", "replied", "later"] }, actor: "" }, orderBy: { createdAt: "desc" }, select: { id: true } });
  await db.email.update({
    where: { id: card.id },
    data: {
      waitingOn: String(before.waitingOn ?? "").slice(0, 200),
      waitingSince: date(before.waitingSince),
      waitingUntil: date(before.waitingUntil),
      chasedAt: date(before.chasedAt),
      chaseAt: date(before.chaseAt),
    },
  });
  if (last) await db.activity.delete({ where: { id: last.id } });
}

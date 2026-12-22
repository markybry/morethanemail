import "server-only";
import { db } from "./db";
import { BRIEF_MAX, changeFileList, changeTextList, fits, readFiles, type BriefFile, type ListChange } from "./briefOps";

// A change to a card's brief: only what's given changes. Lists change by
// set/add/remove (see briefOps). waitingSince is a date (YYYY-MM-DD or ISO);
// setting waitingOn without it starts the wait today, and clearing waitingOn
// clears it.
export type BriefPatch = {
  whereItsAt?: string;
  waitingOn?: string;
  waitingSince?: string | null;
  waitingUntil?: string | null; // a date it hangs on; null clears it
  decisions?: ListChange<string>;
  watch?: ListChange<string>;
  files?: ListChange<BriefFile>;
};

export type SavedBrief = {
  whereItsAt: string;
  waitingOn: string;
  waitingSince: string | null;
  waitingUntil: string | null;
  chasedAt: string | null;
  chaseAt: string | null;
  decisions: string[];
  watch: string[];
  files: BriefFile[];
  updatedAt: string | null;
  updatedBy: string;
};

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

function readDate(v: string): Date {
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00` : v);
  if (Number.isNaN(d.getTime())) throw new Error(`"${v}" isn't a date (use YYYY-MM-DD).`);
  return d;
}

// Saves the change on the card (an email added to a card stands for that card),
// noting when and by whom. `by` is the user's name, or the agent's.
export async function saveBrief(userId: string, threadId: string, patch: BriefPatch, by: string): Promise<SavedBrief> {
  const row = await db.email.findUnique({
    where: { userId_threadId: { userId, threadId } },
    select: { id: true, parentId: true },
  });
  if (!row) throw new Error(`No card ${threadId}.`);
  const id = row.parentId ?? row.id;
  const card = await db.email.findUniqueOrThrow({ where: { id } });

  const waitingOn = patch.waitingOn !== undefined ? fits("Who it's waiting on", patch.waitingOn.trim(), BRIEF_MAX.waitingOn) : card.waitingOn;
  let waitingSince = card.waitingSince;
  if (patch.waitingSince !== undefined) waitingSince = patch.waitingSince ? readDate(patch.waitingSince) : null;
  else if (patch.waitingOn !== undefined && waitingOn && waitingOn !== card.waitingOn) waitingSince = startOfToday();
  if (!waitingOn) waitingSince = null;
  const waitingUntil = patch.waitingUntil !== undefined ? (patch.waitingUntil ? readDate(patch.waitingUntil) : null) : card.waitingUntil;
  // A new wait (someone else, or another date) starts afresh: the last chase was about the old one.
  const newWait = waitingOn !== card.waitingOn || waitingUntil?.getTime() !== card.waitingUntil?.getTime();

  const saved = await db.email.update({
    where: { id },
    data: {
      ...(patch.whereItsAt !== undefined ? { summary: fits("Where it's at", patch.whereItsAt, BRIEF_MAX.where) } : {}),
      waitingOn,
      waitingSince,
      waitingUntil,
      ...(newWait ? { chasedAt: null, chaseAt: null } : {}),
      decisions: changeTextList(card.decisions, patch.decisions),
      watch: changeTextList(card.watch, patch.watch),
      files: changeFileList(readFiles(card.files), patch.files),
      briefUpdatedAt: new Date(),
      briefUpdatedBy: by.trim().slice(0, 60),
    },
  });
  return {
    whereItsAt: saved.summary,
    waitingOn: saved.waitingOn,
    waitingSince: saved.waitingSince?.toISOString() ?? null,
    waitingUntil: saved.waitingUntil?.toISOString() ?? null,
    chasedAt: saved.chasedAt?.toISOString() ?? null,
    chaseAt: saved.chaseAt?.toISOString() ?? null,
    decisions: saved.decisions,
    watch: saved.watch,
    files: readFiles(saved.files),
    updatedAt: saved.briefUpdatedAt?.toISOString() ?? null,
    updatedBy: saved.briefUpdatedBy,
  };
}

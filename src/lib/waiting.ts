import type { BoardEmail, LaneDTO } from "./types";
import { dayOf } from "./day";
import { isMine } from "./owners";

// Lists aren't special (the user names their own), so a list for waiting is
// known by its name, or the name of the list it's a section of.
const WAIT = /\bwait|\bon hold\b|\bblocked\b/i;
export function isWaitingList(lanes: Pick<LaneDTO, "id" | "name" | "parentId" | "finished">[], id: string | undefined): boolean {
  const lane = lanes.find((l) => l.id === id);
  if (!lane || lane.finished) return false;
  return WAIT.test(lane.name) || WAIT.test(lanes.find((l) => l.id === lane.parentId)?.name ?? "");
}

// Moved into a waiting list from outside one, with nobody down as who it's
// waiting on (or only the user): worth asking. A day still to come, with nobody
// named, is an answer too (a repair that waits for a move).
export const asksWho = (lanes: Parameters<typeof isWaitingList>[0], from: string | undefined, to: string, card: Pick<BoardEmail, "brief"> | undefined, myName?: string) =>
  !!card &&
  !(!card.brief.waitingOn.trim() && (card.brief.waitingUntil?.slice(0, 10) ?? "") > dayOf(new Date())) &&
  from !== to && isWaitingList(lanes, to) && !isWaitingList(lanes, from) && (!card.brief.waitingOn.trim() || isMine(card.brief.waitingOn, myName));

"use server";

import { revalidatePath } from "next/cache";
import { ensureMainWorkflow } from "@/lib/board";
import { requireUser } from "@/lib/session";
import { splitCard, undoSplit, type SplitPick, type SplitResult, type SplitTo, type SplitUndo } from "@/lib/splitCard";

// Splitting a card, from its ⋮ menu.

export async function splitOff(cardId: string, pick: SplitPick, to: SplitTo): Promise<SplitResult> {
  const user = await requireUser();
  const ws = await ensureMainWorkflow(user);
  const res = await splitCard(user.id, ws.id, cardId, pick, to);
  revalidatePath("/l/[labelId]", "page");
  return res;
}

export async function undoSplitOff(u: SplitUndo) {
  const user = await requireUser();
  const res = await undoSplit(user.id, u);
  revalidatePath("/l/[labelId]", "page");
  return res;
}

"use server";

import { revalidatePath } from "next/cache";
import { groupCards, relatedChoices, ungroupCards, type GroupChoice, type GroupResult, type GroupUndo } from "@/lib/groupCards";
import { requireUser } from "@/lib/session";

// Grouping cards under a label, from a card's ⋮ menu.

export async function fetchGroupChoices(cardId: string): Promise<GroupChoice[]> {
  const user = await requireUser();
  return relatedChoices(user.id, cardId);
}

export async function groupUnderLabel(cardIds: string[], name: string): Promise<GroupResult> {
  const user = await requireUser();
  const res = await groupCards(user, cardIds, name);
  revalidatePath("/l/[labelId]", "page");
  return res;
}

export async function undoGroup(u: GroupUndo) {
  const user = await requireUser();
  const res = await ungroupCards(user, u);
  revalidatePath("/l/[labelId]", "page");
  return res;
}

"use server";

import { requireUser } from "@/lib/session";
import { relate, relatedTo, unrelate, type Related } from "@/lib/relations";

// Related cards, from the card's panel. A card is given by its id or its number.

export async function fetchRelated(cardId: string): Promise<Related[]> {
  const user = await requireUser();
  return relatedTo(user.id, cardId);
}

export async function relateCards(cardId: string, other: string, note = ""): Promise<{ related?: Related[]; error?: string }> {
  const user = await requireUser();
  const res = await relate(user.id, cardId, other.trim(), note);
  if ("error" in res) return { error: res.error };
  return { related: await relatedTo(user.id, cardId) };
}

export async function unrelateCards(cardId: string, other: string): Promise<{ related?: Related[]; error?: string }> {
  const user = await requireUser();
  const res = await unrelate(user.id, cardId, other);
  if ("error" in res) return { error: res.error };
  return { related: await relatedTo(user.id, cardId) };
}

import { senderAddress } from "./cards";

// The address mail about a label goes out from (work mail from the work address).
// Set per label in Settings; a label with none of its own takes its parent's. A
// draft sent from a card is checked against it first (lib/drafts); for a reply in
// Gmail, the card says which address to use, and points out a message that went
// from another one. No server code here.

export type SendFrom = Record<string, string>; // label id -> address

export function readSendFrom(json: unknown): SendFrom {
  if (!json || typeof json !== "object" || Array.isArray(json)) return {};
  return Object.fromEntries(Object.entries(json).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].includes("@")));
}

// The addresses that are right for something with these labels: none when no label
// says. More than one when it has unrelated labels that differ: any of them will do.
export function sendFromFor(labelIds: string[], nameOf: (id: string) => string | undefined, rules: SendFrom): string[] {
  const byName = new Map(Object.entries(rules).flatMap(([id, address]) => (nameOf(id) ? [[nameOf(id)!, address] as const] : [])));
  if (!byName.size) return [];
  const names = labelIds.flatMap((id) => nameOf(id) ?? []);
  // "pal" beside "pal/client" adds nothing: the closer label decides.
  const closest = names.filter((n) => !names.some((x) => x.startsWith(`${n}/`)));
  const out = new Set<string>();
  for (const name of closest) {
    const parts = name.split("/");
    while (parts.length) {
      const address = byName.get(parts.join("/"));
      if (address) {
        out.add(address);
        break;
      }
      parts.pop();
    }
  }
  return [...out];
}

// The address a message of the user's own wrongly went from, or null. `sent`: Gmail
// says they sent it; without that, it's theirs if it's from an address known as theirs.
export function wrongSender(m: { from: string; sent?: boolean }, right: string[], mine: string[]): string | null {
  if (!right.length) return null;
  const from = senderAddress(m.from);
  if (right.includes(from)) return null;
  return m.sent || mine.includes(from) ? from : null;
}

// The address filled in for a draft: the card's, or the draft's own when nothing
// says what the card's is. "" when the card has several.
export const filledFrom = (right: string[], draftFrom: string) => (right.length > 1 ? "" : (right[0] ?? draftFrom));

// Whether the user has to say who a draft goes from before it's sent: there's no
// one address to fill in, or the draft is from another.
export const mustChooseFrom = (right: string[], draftFrom: string) => !filledFrom(right, draftFrom) || (!!draftFrom && draftFrom !== filledFrom(right, draftFrom));

export const myAddresses = (me: string, rules: SendFrom) => [me.toLowerCase(), ...Object.values(rules)];

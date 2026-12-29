// Margo (PAL's care records app) holds the case: background, decisions, things
// to watch, incidents. A card here holds the correspondence about it. A card is
// tied to a case by an ordinary link whose address is a Margo case, so merging,
// splitting and undo carry it like any other link. A card can have several (one
// safeguarding concern can be a case for each of two clients).
// No server code here: the card's page uses it too.

const MARGO = "https://margo.primaryaccessltd.co.uk";
const CASE_PATH = /^\/residents\/([\w-]+)\/record\/cases\/([\w-]+)\/?$/;

export type MargoCase = { linkId: string; url: string; title: string; residentId: string; caseId: string };

export const caseUrl = (residentId: string, caseId: string) => `${MARGO}/residents/${residentId}/record/cases/${caseId}`;

// The case an address is for, or null when it isn't a Margo case.
export function readCaseUrl(raw: string): { residentId: string; caseId: string } | null {
  try {
    const u = new URL(raw.trim());
    const m = u.origin === MARGO ? u.pathname.match(CASE_PATH) : null;
    return m ? { residentId: m[1], caseId: m[2] } : null;
  } catch {
    return null;
  }
}

export const margoCases = (links: { id: string; url: string; title: string }[]): MargoCase[] =>
  links.flatMap((l) => {
    const c = readCaseUrl(l.url);
    return c ? [{ linkId: l.id, url: l.url, title: l.title, ...c }] : [];
  });

// Where it's at, on a card with a case: a line or two on the conversation.
export const CASE_WHERE_MAX = 400;

// Why an agent's brief change doesn't belong on a card with a Margo case, or null.
export function belongsInMargo(card: { links: { id: string; url: string; title: string }[] }, c: { where_its_at?: string }): string | null {
  const cases = margoCases(card.links);
  if (!cases.length || (c.where_its_at?.length ?? 0) <= CASE_WHERE_MAX) return null;
  return `Nothing was saved. This card has a case in Margo, so where_its_at here is only a line or two on the correspondence, up to ${CASE_WHERE_MAX} characters (that was ${c.where_its_at!.length}). The full position goes in Margo (case_id ${cases.map((x) => x.caseId).join(", ")}), with Margo's save_client_case.`;
}

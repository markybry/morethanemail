import { cardFor } from "@/lib/cardOps";
import { exportName, exportZip, gatherCard, readExportToken } from "@/lib/cardExport";
import { runAs } from "@/lib/session";

// A card's export (from export_card): a zip of its PDF and attachments, sent
// as it's made, so a large one isn't held to the 4.5 MB response limit. The
// signed link is the permission; it lasts an hour.
export const maxDuration = 300;

const say = (status: number, text: string) => new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const got = readExportToken((await params).token);
  if (got === "expired") return say(410, "This export link has expired (they last an hour). Ask for a new one.");
  if (!got) return say(404, "No such export.");
  const { userId, cardId } = got;

  // The card is checked first, so a missing one is a plain error, not a broken zip.
  const card = await runAs(userId, () => cardFor(userId, cardId));
  if (typeof card === "string") return say(404, card);
  const name = exportName(card.number, card.title);

  // Gmail is read inside the stream, so the download starts straight away.
  // (Made inside runAs: the stream's work carries on as this user.)
  const body = await runAs(userId, async () => exportZip(() => gatherCard(cardId), name));
  return new Response(
    body,
    {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_")}.zip"; filename*=UTF-8''${encodeURIComponent(name)}.zip`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

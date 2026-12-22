import { exportName } from "@/lib/cardExport";
import { labelSummary, summaryPdf } from "@/lib/labelSummary";
import { requireUser } from "@/lib/session";

// A label's summary as a PDF, for the signed-in user.
export const maxDuration = 60;

export async function GET(_req: Request, { params }: { params: Promise<{ labelId: string }> }) {
  await requireUser();
  const s = await labelSummary(decodeURIComponent((await params).labelId));
  if (!s) return new Response("No such label.", { status: 404 });
  const name = `${exportName(null, s.name.split("/").join(" "))} ${s.at.slice(0, 10)}.pdf`;
  return new Response(Buffer.from(await summaryPdf(s)), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

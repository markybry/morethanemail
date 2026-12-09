import { db } from "@/lib/db";
import { hashSecret } from "@/lib/oauth";

// An app signing itself out (RFC 7009): either of its tokens ends the grant.
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const token = form?.get("token");
  if (typeof token === "string" && token) {
    const h = hashSecret(token);
    await db.oAuthGrant.updateMany({
      where: { OR: [{ accessHash: h }, { refreshHash: h }], revokedAt: null },
      data: { revokedAt: new Date(), accessHash: null, refreshHash: null },
    });
  }
  return new Response(null, { status: 200 });
}
